import { schema } from "@destack/schema";
import { PackageId, type PackageVersion } from "@destack/package";
import {
    type ObjectReference,
    AccessName,
    type ObjectTypeReference,
    Scope,
    type Subject,
} from "@destack/sync";
import { Condition, type Predicate } from "@destack/db";
import {
    type AccessExpression,
    type AttributeType,
    type ConditionExpression,
} from "./expression.ts";
import { type RelationDescription, SubjectType } from "./subject.ts";
import { AccessError, type Denial } from "../error/index.ts";
import { PolicyDescription } from "./description.ts";
import type { Elevation } from "../context/elevation.ts";

/** The brand of a policy's partition flag, a type with no value at runtime. */
declare const PARTITION: unique symbol;

/** An identifier's type as references keep it: its brand, else any text for a plain string. */
export type BrandedId<Id extends string> = {} extends Omit<Id, keyof string> ? string : Id;

/** The policy of one type of object, with typed references to its permissions and relations. */
export class Policy<
    Name extends string = string,
    Kind extends string = string,
    Partition extends boolean = boolean,
> {
    /** The declaring package, supplied by the module transform. */
    readonly package: PackageVersion;
    /** Whether each of the type's objects is a partition, a brand the type checker alone reads. */
    declare readonly [PARTITION]: Partition;
    /** The package-local object type name. */
    readonly name: Kind;
    /** The immutable serializable definition. */
    readonly definition: PolicyDescription;
    /** The other policies the relations reference as subjects. */
    readonly references: readonly Policy[];
    /** The names of the object attributes conditions read. */
    readonly #attributes: ReadonlySet<string>;
    /** The names of the request attributes conditions read. */
    readonly #context: ReadonlySet<string>;

    /** Require a description the rules encode completely, as describing the policy does. */
    requireValid(): void {
        PolicyDescription.parse(this.definition);
    }

    /** The permission to see relationships: the declared one, else `read` if the type has it. */
    get visibility(): string | undefined {
        const { relationships, permissions } = this.definition;

        return relationships?.read ?? (Object.hasOwn(permissions, "read") ? "read" : undefined);
    }

    /** Qualify the declared subject types by package and freeze a copy of the rules. */
    constructor(
        owner: PackageVersion,
        input: PolicyInput<Name, Kind> & { readonly partition?: Partition },
    ) {
        // qualify the relations and require each to accept a subject type
        const relations = Policy.#qualifyRelations(owner, input);
        Policy.#requireSubjectTypes(relations);

        // remember the policies referenced as subjects and the policies contributed to
        this.references = [
            ...new Set([
                ...Object.values(input.relations ?? {})
                    .flatMap((relation) => relation.subjects)
                    .flatMap((subject) => Policy.#referencedPolicies(subject)),
                ...(input.contributes ?? []).map((entry) => entry.policy),
                ...(input.sets ?? []),
            ]),
        ];

        // retain the declaring package and a frozen copy of the rules
        this.package = owner;
        this.name = input.name;
        this.definition = Policy.#freeze(Policy.#describe(owner, input, relations));

        // collect the names of the attributes conditions read
        this.#attributes = new Set(Object.keys(this.definition.attributes));
        this.#context = new Set(Object.keys(this.definition.context));
    }

    /** Resolve a condition expression over its read attributes: the object's or the request's. */
    resolve(expression: ConditionExpression): Predicate {
        const fields = expression.kind === "resource" ? this.#attributes : this.#context;

        return Condition.resolve(expression.condition, fields);
    }

    /** List the subject sets the type's permissions grant to their members. */
    memberSets(): PermissionReference[] {
        return Object.values(this.definition.permissions).flatMap((expression) =>
            memberSetsOf(expression),
        );
    }

    /** The package-qualified type of the objects. */
    get typeReference(): ObjectTypeReference {
        return { packageId: this.definition.packageId, type: this.definition.name };
    }

    /** Identify an object of this type in the scope containing it. */
    reference<Id extends string>(
        scope: string,
        id: Id,
    ): ObjectReference & { readonly id: BrandedId<Id> } {
        return { packageId: this.definition.packageId, type: this.definition.name, scope, id };
    }

    /** Reference a declared permission of this type, marked declared by the policy alone. */
    permission(name: Name): Permission {
        // require a declared permission
        if (!Object.hasOwn(this.definition.permissions, name)) {
            throw AccessError.of("DECLARATION_BROKEN", `unknown permission: '${name}'`);
        }

        return Permission.parse({
            packageId: this.definition.packageId,
            type: this.definition.name,
            name,
        });
    }

    /** Decide whether the objects publish to a caller's scope, the universe or a target. */
    publishesTo(access: {
        readonly scope: string;
        readonly scopes: readonly ObjectReference[];
    }): boolean {
        // match the universe, or a scope of the target's type
        const target = this.definition.publishes;
        const first = access.scopes[0];

        return target === "universe"
            ? access.scope === Scope.universe.id
            : target !== undefined &&
                  first?.id === access.scope &&
                  first.packageId === target.packageId &&
                  first.type === target.type;
    }

    /** Determine whether a subject is one object of this type, not a set or another type's. */
    is(subject: Subject): boolean {
        return (
            subject.relation === undefined &&
            subject.packageId === this.definition.packageId &&
            subject.type === this.definition.name
        );
    }

    /** Accept the members of one of this type's relations as subjects. */
    members(relation: string): PolicySubject {
        return new PolicySubject(this, AccessName.parse(relation), false);
    }

    /** Accept every object of this type through one relationship. */
    all(): PolicySubject {
        return new PolicySubject(this, undefined, true);
    }

    /** Qualify a declared subject type with the package declaring it. */
    static subjectType(packageId: PackageId, subject: SubjectTypeInput): SubjectType {
        // accept a policy's objects
        if (subject instanceof Policy) {
            return { packageId: subject.definition.packageId, type: subject.definition.name };
        }
        // accept a policy's members or all of its objects
        else if (subject instanceof PolicySubject) {
            return subject.type();
        }
        // accept a qualified subject type
        else if (typeof subject !== "string") {
            return SubjectType.parse(subject);
        }

        // parse `type`, `type#relation` and `type:*`
        const match = /^([a-z][a-z0-9-]*)(?:#([a-z][a-z0-9-]*)|(:\*))?$/u.exec(subject);
        if (!match) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `subject type '${subject}' does not match the declaration`,
            );
        }

        return SubjectType.parse({
            packageId,
            type: match[1],
            ...(match[2] === undefined ? {} : { relation: match[2] }),
            ...(match[3] === undefined ? {} : { wildcard: true }),
        });
    }

    /** Qualify the package's subject types, defaulting relation grants to the policy's. */
    static #qualifyRelations<Name extends string>(
        owner: PackageVersion,
        input: PolicyInput<Name>,
    ): Record<string, RelationDescription> {
        return Object.fromEntries(
            Object.entries(input.relations ?? {}).map(([name, relation]) => {
                const grantedBy =
                    relation.grantedBy === undefined ? input.grantedBy : relation.grantedBy;

                return [
                    name,
                    {
                        subjects: relation.subjects.map((subject) =>
                            Policy.subjectType(owner.id, subject),
                        ),
                        ...(grantedBy === undefined || grantedBy === null ? {} : { grantedBy }),
                        ...(relation.open === true ? { open: true } : {}),
                        ...(relation.isScope === true ? { isScope: true } : {}),
                        ...(relation.concealed === true ? { concealed: true } : {}),
                        ...(relation.isRequired === true ? { isRequired: true } : {}),
                        ...(relation.onDelete === undefined ? {} : { onDelete: relation.onDelete }),
                    },
                ];
            }),
        );
    }

    /** Require every row relation to accept a subject type unless other types add themselves. */
    static #requireSubjectTypes(relations: Readonly<Record<string, RelationDescription>>): void {
        for (const [name, relation] of Object.entries(relations)) {
            if (
                relation.subjects.length === 0 &&
                relation.open !== true &&
                relation.isScope !== true
            ) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `relation '${name}' has no subject type and is not open`,
                );
            }
        }
    }

    /** Describe a declared policy as plain values. */
    static #describe<Name extends string>(
        owner: PackageVersion,
        input: PolicyInput<Name>,
        relations: Readonly<Record<string, RelationDescription>>,
    ): PolicyDescription {
        return {
            packageId: owner.id,
            name: input.name,
            attributes: input.attributes ?? {},
            context: input.context ?? {},
            relations,
            permissions: input.permissions,
            ...(input.grantedBy === undefined ? {} : { grantedBy: input.grantedBy }),
            ...(input.relationships === undefined
                ? {}
                : { relationships: { read: input.relationships.read } }),
            ...(input.reserved === undefined ? {} : { reserved: [...input.reserved] }),
            ...(input.elevated === undefined
                ? {}
                : {
                      elevated: Object.fromEntries(
                          Object.entries<Elevation | undefined>(input.elevated).flatMap(
                              ([permission, elevation]): [string, Elevation][] =>
                                  elevation === undefined ? [] : [[permission, elevation]],
                          ),
                      ),
                  }),
            ...(input.suspended === undefined ? {} : { suspended: [...input.suspended] }),
            ...(input.moving === undefined ? {} : { moving: [...input.moving] }),
            ...(input.scope === true ? { scope: true } : {}),
            ...(input.partition === true ? { partition: true } : {}),
            ...(input.isGlobal === true ? { isGlobal: true } : {}),
            ...(input.scopes === undefined
                ? {}
                : {
                      scopes: input.scopes.map((scope) => ({
                          packageId: scope.definition.packageId,
                          type: scope.name,
                      })),
                  }),
            ...(input.publishes === undefined
                ? {}
                : {
                      publishes:
                          input.publishes === "universe"
                              ? "universe"
                              : {
                                    packageId: input.publishes.definition.packageId,
                                    type: input.publishes.name,
                                },
                  }),
            ...(input.contributes === undefined || input.contributes.length === 0
                ? {}
                : {
                      contributes: input.contributes.map((entry) => ({
                          packageId: entry.policy.definition.packageId,
                          type: entry.policy.definition.name,
                          relation: entry.relation,
                          ...(entry.members === undefined ? {} : { members: entry.members }),
                      })),
                  }),
        };
    }

    /** Freeze every declaration node after copying it. */
    static #freeze<Value>(value: Value): Value {
        // freeze the children before the node
        if (value !== null && typeof value === "object") {
            for (const child of Object.values(value)) {
                Policy.#freeze(child);
            }
            Object.freeze(value);
        }

        return value;
    }

    /** List the policy a relation's subject type references, none for a plain subject type. */
    static #referencedPolicies(subject: SubjectTypeInput): Policy[] {
        // key a policy by itself
        if (subject instanceof Policy) {
            return [subject];
        }
        // key the policy of a subject set
        else if (subject instanceof PolicySubject) {
            return [subject.policy];
        }
        // reference nothing else
        else {
            return [];
        }
    }
}

/** A subject type from a policy: the members of one of its relations, or all its objects. */
export class PolicySubject {
    /** The policy whose objects are the subjects. */
    readonly policy: Policy;
    /** The relation whose members are the subjects, for a subject set. */
    readonly relation: string | undefined;
    /** Whether one relationship relates every object of the type. */
    readonly isWildcard: boolean;

    /** Retain the policy and the form of its subjects. */
    constructor(policy: Policy, relation: string | undefined, isWildcard: boolean) {
        this.policy = policy;
        this.relation = relation;
        this.isWildcard = isWildcard;
    }

    /** Qualify the subject type by the policy's package. */
    type(): SubjectType {
        return {
            packageId: this.policy.definition.packageId,
            type: this.policy.definition.name,
            ...(this.relation === undefined ? {} : { relation: this.relation }),
            ...(this.isWildcard ? { wildcard: true as const } : {}),
        };
    }
}

/** A stable reference to a declared permission, independent of a package version. */
const permissionReference = schema.object({
    /** The package that declares the permission. */
    packageId: PackageId,
    /** The declaration-local object type name. */
    type: AccessName,
    /** The permission name within that object type. */
    name: AccessName,
});
/** A stable reference to a declared permission, independent of a package version. */
export type PermissionReference = schema.Infer<typeof permissionReference>;

/** What a refusal names: a stored object, a new one, or a type's objects in a scope. */
export type RefusedTarget =
    | Pick<ObjectReference, "type" | "scope" | "id">
    | {
          /** The type's name. */
          readonly type: string;
          /** The type's plural, naming its objects in a scope. */
          readonly plural: string;
          /** The scope the call acts in. */
          readonly scope: string;
          /** A new object a creation writes, or the objects a scoped call acts on. */
          readonly state: "new" | "scope";
      };

/** A permission of an object type, and its key. */
export const PermissionReference = Object.assign(permissionReference, {
    /** Write the refusal of a caller without a permission on an object, a new one, or a scope's. */
    forbidden(
        permission: Pick<PermissionReference, "type" | "name">,
        object: RefusedTarget,
        caller: Pick<Subject, "type" | "scope" | "id"> | undefined,
    ): string {
        // name the permission, the caller and the object, quoting each value
        const denied = `${permission.type}.${permission.name}`;
        const who =
            caller === undefined
                ? "an anonymous caller"
                : `${caller.type} '${caller.scope}/${caller.id}'`;
        const on =
            "id" in object
                ? `${object.type} '${object.scope}/${object.id}'`
                : object.state === "new"
                  ? `a new ${object.type} in '${object.scope}'`
                  : `${object.plural} in '${object.scope}'`;

        return `permission '${denied}' is forbidden: ${who} cannot ${permission.name} ${on}`;
    },

    /** Describe a refusal for its data: the permission, the object and the caller refused. */
    denial(
        permission: Pick<PermissionReference, "type" | "name">,
        object: RefusedTarget,
        caller: Pick<Subject, "type" | "scope" | "id"> | undefined,
    ): Denial {
        return {
            permission: `${permission.type}.${permission.name}`,
            object:
                "id" in object
                    ? `${object.type} ${object.scope}/${object.id}`
                    : `${object.type} ${object.scope}`,
            caller:
                caller === undefined ? "anonymous" : `${caller.type} ${caller.scope}/${caller.id}`,
        };
    },

    /** Key a permission without collisions. */
    key(permission: Pick<PermissionReference, "packageId" | "type" | "name">): string {
        return JSON.stringify([permission.packageId, permission.type, permission.name]);
    },
});

/** A permission a policy declares, branded by `Policy.permission`'s parse. */
export const Permission = permissionReference.brand<"permission">();

/** A permission of a policy, produced by `Policy.permission`. */
export type Permission = schema.Infer<typeof Permission>;

/** A subject type accepted by a policy. */
export type SubjectTypeInput = string | Policy | PolicySubject | SubjectType;

/** A relation as declared, with subject types not yet qualified by package. */
export interface RelationInput {
    /** The subject types the relation accepts. */
    readonly subjects: readonly SubjectTypeInput[];
    /** The permission to grant and revoke the relation: the policy's if absent, none if null. */
    readonly grantedBy?: string | null;
    /** Whether other types add themselves as subject types, as an attachment's hosts do. */
    readonly open?: true;
    /** Whether the relation is to each object's containing scope, decided by the scope chain. */
    readonly isScope?: true;
    /** Whether the relation's relationships show only to callers with its granting permission. */
    readonly concealed?: true;
    /** Whether each object keeps at least one relationship of the relation, as its owners. */
    readonly isRequired?: true;
    /** Whether the rows with a deleted subject go with it, as SQL's ON DELETE CASCADE. */
    readonly onDelete?: "cascade";
}

/** A policy as declared: a type of objects, of scopes, or of scopes each a partition. */
export type PolicyInput<Name extends string, Kind extends string = string> = PolicyFields<
    Name,
    Kind
> &
    (
        | {
              /** Whether the type's objects contain others: no. */
              readonly scope?: false;
              /** Whether each object is a partition: never outside scopes. */
              readonly partition?: never;
          }
        | {
              /** Whether the type's objects contain others: yes, as scopes. */
              readonly scope: true;
              /** Whether each of the type's objects is a partition. */
              readonly partition?: boolean;
          }
    );

/** The fields of a declared policy beside whether its objects are scopes. */
interface PolicyFields<Name extends string, Kind extends string> {
    /** The declaration-local object type name. */
    readonly name: Kind;
    /** Required object attributes used by permission expressions. */
    readonly attributes?: Readonly<Record<string, AttributeType>>;
    /** Required request attributes used by permission expressions. */
    readonly context?: Readonly<Record<string, AttributeType>>;
    /** Relations to subjects and to other objects. */
    readonly relations?: Readonly<Record<string, RelationInput>>;
    /** Named permission expressions. */
    readonly permissions: Readonly<Record<Name, AccessExpression>>;
    /** The permission to bind roles on an object and grant relations without a separate one. */
    readonly grantedBy?: NoInfer<Name>;
    /** The permission a caller sees the objects' relationships with, `read` by default. */
    readonly relationships?: { readonly read: NoInfer<Name> };
    /** Permissions owner roles leave out, granted only by their expressions and listing roles. */
    readonly reserved?: readonly NoInfer<Name>[];
    /** Sensitive permissions that apply only after their required authentication. */
    readonly elevated?: Readonly<Partial<Record<NoInfer<Name>, Elevation>>>;
    /** Permissions available while the scope is suspended, such as reading and resuming it. */
    readonly suspended?: readonly NoInfer<Name>[];
    /** Permissions available while the scope moves, such as cancelling the move. */
    readonly moving?: readonly NoInfer<Name>[];
    /** Whether the type's objects live in the universe, like users. */
    readonly isGlobal?: boolean;
    /** The scope types the objects live in: none for the universe alone, any scope when absent. */
    readonly scopes?: readonly Policy[];
    /** Where the objects also list, decided by their own fields: the universe, or a scope type. */
    readonly publishes?: "universe" | Policy;
    /** The open relations of other types this type's objects join, as an attachment's parent. */
    readonly contributes?: readonly {
        readonly policy: Policy;
        readonly relation: string;
        readonly members?: string;
    }[];
    /** The types of the subject sets the permissions grant to their members. */
    readonly sets?: readonly Policy[];
}

/** List the subject sets an expression grants to their members. */
export function memberSetsOf(expression: AccessExpression): PermissionReference[] {
    switch (expression.kind) {
        case "subjectSet":
            return [{ ...expression.object, name: expression.relation }];
        case "union":
        case "intersection":
            return expression.expressions.flatMap(memberSetsOf);
        case "exclusion":
            return [...memberSetsOf(expression.include), ...memberSetsOf(expression.exclude)];
        case "none":
        case "relation":
        case "permission":
        case "resource":
        case "context":
        case "through":
        case "granters":
        case "readers":
        case "contained":
        case "self":
            return [];
    }
}

/** List the relations an expression reads, directly or through an arrow. */
export function relationsOf(expression: AccessExpression): string[] {
    switch (expression.kind) {
        case "relation":
            return [expression.name];
        case "through":
            return [expression.relation];
        case "union":
        case "intersection":
            return expression.expressions.flatMap(relationsOf);
        case "exclusion":
            return [...relationsOf(expression.include), ...relationsOf(expression.exclude)];
        case "none":
        case "permission":
        case "resource":
        case "context":
        case "granters":
        case "readers":
        case "contained":
        case "subjectSet":
        case "self":
            return [];
    }
}
