import { ObjectError } from "../error/error.ts";
import * as access from "@destack/access";
import { CallError } from "../error/call.ts";

import {
    type AccessExpression,
    Policy,
    principal,
    type RelationInput,
    referencesOf,
    relationsOf,
    ACCESS_MAPPINGS,
    type TableMapping,
} from "@destack/access";
import type { PackageVersion, PackageId } from "@destack/package";
import { Field } from "../field/field.ts";
import { Shareable } from "../trait/shareable.ts";
import { derivePermissions, type TraitObject, type TraitPolicy } from "../trait/trait.ts";
import { Casing } from "./name.ts";
import { AccessName, ObjectReference, ObjectTypeReference, Scope, Subject } from "@destack/sync";
import { TABLE, type Table } from "@destack/db";
import { type JsonObject, present, schema } from "@destack/schema";
import type { MethodCall } from "../method/call.ts";
import type { Method } from "../method/method.ts";
import { Page } from "../method/page.ts";
import {
    ObjectPermissions,
    ObjectScope,
    ObjectType,
    SCOPE,
    type ObjectDefinition,
    type ObjectRelationInput,
} from "./object.ts";
import type { Authorization } from "../server/authorization.ts";

/** The access policy of a type's objects, with their row mapping and multi-type authorizer. */
export const ObjectPolicy = {
    /** Build a type's policy of declared permissions and relations with its traits' policies. */
    policy(
        type: ObjectType,
        definition: ObjectDefinition,
        owner: PackageVersion,
    ): { permissions: string[]; policy: Policy } {
        // collect the declared permissions, the traits' policies and the permissions they derive
        const permissions = ObjectPermissions.expressions(definition.permissions ?? []);
        const names = Object.keys(permissions);

        // reserve PRESENT
        ObjectPolicy.reserve(type, definition, permissions);

        // build the traits' policies
        const object = ObjectPolicy.traitObject(type, (definition.represents?.package ?? owner).id);
        const policies = type.traits.flatMap(({ trait, options }) =>
            trait.policy === undefined ? [] : [trait.policy(options, object, names)],
        );
        const managing =
            type.declaration === undefined ? [] : [derivePermissions(names, ["manage"])];
        const derived = Object.fromEntries(
            [...policies, ...managing].flatMap((policy) =>
                Object.entries(policy.permissions ?? {}),
            ),
        );

        // resolve the relations declared, read from fields and enclosing scopes by either kind of permission
        const read = { ...derived, ...permissions };
        const relations = ObjectPolicy.declaredRelations(type, definition, owner, read);

        // register the policy, which also lists the derived permissions
        const policy = ObjectPolicy.objectPolicy(owner, definition, {
            relations,
            permissions,
            derived,
            policies,
        });

        return { permissions: Object.keys(policy.definition.permissions), policy };
    },

    /** Refuse PRESENT in declared permissions, derivations and methods. */
    reserve(
        type: ObjectType,
        definition: ObjectDefinition,
        permissions: Readonly<Record<string, AccessExpression>>,
    ): void {
        // refuse PRESENT as a declared permission
        const { PRESENT } = access;
        if (Object.hasOwn(permissions, PRESENT)) {
            throw new TypeError(
                `object '${definition.name}' cannot declare permission '${PRESENT}': only reading derives it`,
            );
        }

        // refuse a permission that derives from PRESENT
        const deriving = Object.entries(permissions).find(([, expression]) =>
            ObjectPolicy.derives(expression, PRESENT),
        );
        if (deriving !== undefined) {
            throw new TypeError(
                `permission '${definition.name}.${deriving[0]}' cannot derive from '${PRESENT}': it gives nothing beyond it`,
            );
        }

        // refuse a method bound to PRESENT
        const binding = Object.entries(type.methods).find(
            ([, method]) => method.permission === PRESENT,
        );
        if (binding !== undefined) {
            throw new TypeError(
                `method '${definition.name}.${binding[0]}' cannot take permission '${PRESENT}': it binds no method`,
            );
        }
    },

    /** Report whether an expression derives from a permission, here or through a relation. */
    derives(expression: AccessExpression, name: string): boolean {
        // derive from the permission itself, else from an operand
        if (expression.kind === "permission" || expression.kind === "through") {
            const source =
                expression.kind === "permission" ? expression.name : expression.permission;

            return source === name;
        }
        // derive from a union when any branch does
        else if (expression.kind === "union") {
            return expression.expressions.some((each) => ObjectPolicy.derives(each, name));
        }
        // derive from an intersection only when every branch does, so a permission may narrow another
        else if (expression.kind === "intersection") {
            return (
                expression.expressions.length > 0 &&
                expression.expressions.every((each) => ObjectPolicy.derives(each, name))
            );
        }
        // derive from an exclusion when its included branch does
        else if (expression.kind === "exclusion") {
            return ObjectPolicy.derives(expression.include, name);
        }
        // other expressions derive from no permission
        else {
            return false;
        }
    },

    /** Map a type's rows for access: its table, relations and attributes. */
    mapping(type: ObjectType): TableMapping {
        // replicate every propagated row the condition matches
        const propagated =
            type.propagated === undefined ? {} : { propagated: type.propagated.where ?? {} };

        // reuse the mapping of another package's table
        const foreign = type.source.mapping;
        if (foreign !== undefined) {
            return { ...foreign, policy: type.policy, ...propagated };
        }

        // map each declared relation to its field and add trait mappings
        const relations = ObjectPolicy.fieldRelations(type);
        const placed: Partial<Pick<TableMapping, "parent">> = {};
        for (const { relations: traitRelations, ...rest } of ObjectPolicy.traitMappings(type)) {
            Object.assign(relations, traitRelations);
            Object.assign(placed, rest);
        }

        // map the self relation to the principal each object stands for under its identifier, in the universe for a global principal
        const self = type.declared.relations?.["self"];
        if (Object.hasOwn(type.policy.definition.relations, "self")) {
            const isGlobal =
                type.represents?.definition.isGlobal === true ||
                (self !== undefined &&
                    self.subjects.every(
                        (subject) =>
                            subject instanceof Policy && subject.definition.isGlobal === true,
                    ));
            relations["self"] = isGlobal
                ? { column: "id", scope: Scope.universe.id }
                : { column: "id" };
        }

        // assemble the mapping
        return {
            policy: type.policy,
            table: type.table,
            id: "id",
            ...(type.isUniverseOnly ? {} : { scope: "scope" }),
            attributes: Object.fromEntries(
                Object.keys(type.policy.definition.attributes).map((name) => [
                    name,
                    Casing.camel(name),
                ]),
            ),
            relations,
            references: ObjectPolicy.fieldReferences(type),
            ...(type.owner === undefined ? {} : { owner: type.owner }),
            ...propagated,
            ...placed,
        };
    },

    /** Map the fields the permissions decide by the granters or readers of, to their columns. */
    fieldReferences(type: ObjectType): NonNullable<TableMapping["references"]> {
        // find the reference fields the permissions decide by
        const decided = new Set(
            Object.values(type.policy.definition.permissions).flatMap(referencesOf),
        );
        const fields = Object.entries(type.fields).filter(
            ([name, field]) => decided.has(Casing.kebab(name)) && field.reference === "object",
        );

        // map each to its columns, in the object's own scope where it has none
        const columns = type.table[TABLE].columns;

        return Object.fromEntries(
            fields.map(([name]) => [
                Casing.kebab(name),
                {
                    packageId: `${name}PackageId`,
                    type: `${name}Type`,
                    scope: Object.hasOwn(columns, `${name}Scope`) ? `${name}Scope` : "scope",
                    id: `${name}Id`,
                },
            ]),
        );
    },

    /** Decide a subject's permission on an object the call's scope decides. */
    async check(context: MethodCall): Promise<schema.Infer<typeof CheckResult>> {
        // require an object the call's scope decides, and a permission its type declares
        const { subject, permission, object } = CheckInput.parse(context.input);
        const { authorization } = context;
        const { authorizer, snapshot } = authorization;
        const { policy, asked } = ObjectPolicy.asked(context, object, permission, authorization);
        const asking = await authorization.in(context.scope);

        // decide the caller's access under its delegates and grant
        const caller = context.caller.subject;
        if (caller !== undefined && Subject.same(caller, subject)) {
            return {
                isAllowed: (await authorizer.check(snapshot, asked, object, asking)).isAllowed,
            };
        }

        // decide another subject's access only for the object's grantors, as explanations do
        const gate = policy.definition.grantedBy;
        const granting =
            gate === undefined
                ? undefined
                : await authorizer.check(snapshot, { ...asked, name: gate }, object, asking);
        if (granting?.isAllowed !== true) {
            throw ObjectError.of(
                "CHECK_DENIED",
                `access check of ${object.type} is forbidden: checking another subject's access needs '${gate ?? "a grant permission"}'`,
            );
        }

        return { isAllowed: await context.permits(subject, asked, object) };
    },

    /** Decide whether the caller may look up the subjects with permissions on an object. */
    async checkLookup(context: MethodCall): Promise<schema.Infer<typeof CheckResult>> {
        // require an object the call's scope decides
        const { object } = CheckLookupInput.parse(context.input);
        const { authorization } = context;
        const { authorizer, snapshot } = authorization;
        ObjectPolicy.requireGoverned(context, object, authorization);
        const asking = await authorization.in(context.scope);
        const { isAllowed } = await authorizer.checkVisibility(snapshot, object, asking);

        return { isAllowed };
    },

    /** List a page of the subjects of a type with a permission on an object (LookupSubjects). */
    async lookup(context: MethodCall): Promise<schema.Infer<typeof LookupResult>> {
        // require an object the call's scope decides, and a permission its type declares
        const { object, permission, type, ...paging } = LookupInput.parse(context.input);
        const { authorization } = context;
        const { authorizer, snapshot } = authorization;
        const { asked } = ObjectPolicy.asked(context, object, permission, authorization);
        const asking = await authorization.in(context.scope);

        // require the caller to see the object's relationships, whom a lookup reveals
        const { isAllowed, missing } = await authorizer.checkVisibility(snapshot, object, asking);
        if (!isAllowed) {
            throw ObjectError.of(
                "LOOKUP_DENIED",
                missing === undefined
                    ? `lookup of '${permission}' on ${object.type} is forbidden: nothing it is in shows its relationships`
                    : `lookup of '${permission}' on ${object.type} is forbidden: needs '${missing.name}' on ${missing.type}`,
            );
        }

        // list the page, one more subject telling whether another page follows
        const collection = [object.type, object.id, permission, type.packageId, type.type];
        const page = new Page(paging, collection, schema.string());
        const subjects = await authorizer.subjects(snapshot, asked, object, type, context.now, {
            ...(page.after === undefined ? {} : { after: page.after }),
            limit: page.limit + 1,
        });

        return page.result(subjects, (subject) => Subject.key(subject));
    },

    /** Require an object the call's scope decides and a permission its type declares. */
    asked(
        context: Pick<MethodCall, "scope">,
        object: ObjectReference,
        permission: string,
        authorization: Authorization,
    ) {
        // refuse an object another scope decides, and a permission its type lacks
        ObjectPolicy.requireGoverned(context, object, authorization);
        const policy = authorization.authorizer.schema.policy(object);
        if (!Object.hasOwn(policy.definition.permissions, permission)) {
            throw ObjectError.of(
                "PERMISSION_INVALID",
                `permission '${permission}' is invalid: unknown to ${object.type}`,
            );
        }

        return {
            policy,
            asked: { packageId: object.packageId, type: object.type, name: permission },
        };
    },

    /** Refuse an object whose access another scope decides. */
    requireGoverned(
        context: Pick<MethodCall, "scope">,
        object: ObjectReference,
        authorization: Authorization,
    ): void {
        const scope = authorization.authorizer.chain.governingScope(object);
        if (scope !== context.scope) {
            throw ObjectError.of(
                "SCOPE_INVALID",
                `${object.type} '${object.id}' is invalid: decided in '${scope}', not '${context.scope}'`,
            );
        }
    },

    /** Refuse a relationship or invitation outside the call's scope, the scope it lives in. */
    async requireScope(
        context: MethodCall,
        request: { readonly object: ObjectReference } & ({ relation: string } | { role: string }),
    ): Promise<void> {
        const scope = await access.Relationship.scope(context.authorization.snapshot, request);
        if (scope !== context.scope) {
            throw ObjectError.of(
                "SCOPE_INVALID",
                `relationship on ${request.object.type} '${request.object.id}' is invalid: in '${scope}', not '${context.scope}'`,
            );
        }
    },

    /** Read an object the store has, refusing a missing one and, when excluded, a trashed one. */
    async requireObject(
        context: MethodCall,
        object: ObjectReference,
        { deleted }: { readonly deleted: "exclude" | "include" },
    ): Promise<{ readonly type: ObjectType; readonly row: JsonObject }> {
        // read the object through its type's table, refusing a type the store does not serve
        const { store } = context.execution;
        const key = ObjectTypeReference.key(object);
        const type = store.objects.find(
            (served) => ObjectTypeReference.key(served.typeReference) === key,
        );
        const [row] =
            type === undefined
                ? []
                : await context.snapshot
                      .read(type.table)
                      .findMany({ where: { id: object.id, scope: object.scope } });

        // refuse a missing or trashed object
        const deletedAt: unknown = row?.["deletedAt"];
        if (row === undefined || type === undefined) {
            throw CallError.missing(object.type, object.id);
        } else if (deleted === "exclude" && deletedAt !== undefined && deletedAt !== null) {
            throw type.refusal(object.id, "trashed");
        }

        return { type, row: schema.jsonObject().parse(row) };
    },

    /** Find the scope object of the call's scope. */
    scopeObject(context: MethodCall): Promise<ObjectReference> {
        return Scope.object(context.snapshot, context.scope);
    },

    /** Read how access maps one of its tables, typed by that table. */
    readMapping<Mapped extends Table>(
        table: Mapped,
    ): Omit<TableMapping, "table" | "policy"> & { readonly table: Mapped } {
        const { policy: _policy, ...mapping } = present(
            ACCESS_MAPPINGS.find((each) => each.table === table),
            `the access mapping of ${table[TABLE].name}`,
        );

        return { ...mapping, table };
    },

    /** Resolve a definition's declared relations, its permissions' field relations, and scopes. */
    declaredRelations(
        type: ObjectType,
        definition: ObjectDefinition,
        owner: PackageVersion,
        permissions: Readonly<Record<string, AccessExpression>>,
    ): Record<string, RelationInput> {
        // resolve declared relations
        const relations: Record<string, RelationInput> = {};
        for (const [name, relation] of Object.entries(definition.relations ?? {})) {
            relations[name] = {
                subjects: relation.subjects.map((subject) =>
                    ObjectPolicy.resolveSubject(subject, owner),
                ),
                ...(relation.grantedBy === undefined ? {} : { grantedBy: relation.grantedBy }),
                ...(relation.concealed === true ? { concealed: true } : {}),
                ...(relation.isRequired === true ? { isRequired: true } : {}),
                ...(relation.open === true ? { open: true } : {}),
            };
        }

        // derive relations from the fields permissions read, refusing them on a scope
        const decided = new Set(Object.values(permissions).flatMap(relationsOf));
        const leaves = Object.entries(definition.fields ?? {}).flatMap(([name, field]) =>
            Object.entries(field.leaves(name)),
        );
        for (const [property, field] of leaves) {
            const name = Casing.kebab(field.relationAt(property));
            const relation =
                decided.has(name) && relations[name] === undefined
                    ? ObjectPolicy.fieldRelation(field)
                    : undefined;
            if (relation !== undefined && definition.isScope === true) {
                throw new TypeError(
                    `scope '${definition.name}' reads relation '${name}' from a field, so its enclosed objects cannot use it`,
                );
            } else if (relation !== undefined) {
                relations[name] = relation;
            }
        }

        // relate the objects to their scope when a permission reads through it
        const enclosing = type.scopes.filter(
            (scope) => decided.has(scope.name) && relations[scope.name] === undefined,
        );
        for (const scope of enclosing) {
            relations[scope.name] = { subjects: [scope.policy], grantedBy: null, isScope: true };
        }
        if (decided.has(SCOPE) && relations[SCOPE] === undefined) {
            const subjects = type.scopes.map((scope) => scope.policy);
            relations[SCOPE] = { subjects, grantedBy: null, isScope: true };
        }

        return relations;
    },

    /** Resolve a declared relation subject: a type's policy, a package subject type, or as is. */
    resolveSubject(
        subject: ObjectRelationInput["subjects"][number],
        owner: PackageVersion,
    ): RelationInput["subjects"][number] {
        // take an object type's policy
        if (subject instanceof ObjectType) {
            return subject.policy;
        }
        // take a subject type of the package by name
        else if (typeof subject === "string") {
            return Policy.subjectType(owner.id, subject);
        }
        // pass any other subject
        else {
            return subject;
        }
    },

    /** Relate a field to the subjects it refers to, absent for a field referring to none. */
    fieldRelation(field: Field): RelationInput | undefined {
        // relate a principal reference to its kind
        if (field.type === "reference" && field.principals !== undefined) {
            return { subjects: field.principals, grantedBy: null };
        }
        // relate a plain reference to its target type
        else if (field.type === "reference" && field.target) {
            return { subjects: [field.target().policy], grantedBy: null };
        }
        // relate a subject field to its principal kinds
        else if (field.type === "subject") {
            const subjects = field.principals ?? [
                principal.user,
                principal.machine,
                principal.installation,
            ];

            return { subjects, grantedBy: null, ...(field.isOpen ? { open: true } : {}) };
        }
        // relate an object field to its types, or openly to any type
        else if (field.types !== undefined) {
            const { types } = field;

            return types.length === 0
                ? { subjects: [], grantedBy: null, open: true }
                : {
                      subjects: types.map((type) =>
                          type instanceof ObjectType ? type.policy : type,
                      ),
                      grantedBy: null,
                  };
        }
        // relate nothing else
        else {
            return undefined;
        }
    },

    /** Assemble a type's policy from its declared and represented rules and its traits'. */
    objectPolicy(
        owner: PackageVersion,
        definition: ObjectDefinition<string, Readonly<Record<string, Method>>>,
        rules: {
            /** The relations the definition declares, reads from fields and enclosing scopes. */
            readonly relations: Readonly<Record<string, RelationInput>>;
            /** The permission expressions the definition declares. */
            readonly permissions: Readonly<Record<string, AccessExpression>>;
            /** The permission expressions the traits derive. */
            readonly derived: Readonly<Record<string, AccessExpression>>;
            /** The traits' policies. */
            readonly policies: readonly TraitPolicy[];
        },
    ): Policy {
        // refuse to represent a policy of another name
        const represented = definition.represents;
        if (represented && represented.name !== definition.name) {
            throw new TypeError(
                `object '${definition.name}' cannot represent '${represented.name}'`,
            );
        }

        // combine the represented, declared and trait rules
        const { relations, permissions, derived, policies } = rules;
        const gate = Shareable.gate(definition);
        const roles = Shareable.of(definition);
        const condition = Shareable.private(definition);

        return new Policy(represented?.package ?? owner, {
            name: definition.name,
            scopes: definition.scope === undefined ? [] : ObjectScope.policies(definition.scope),
            ...(definition.published === undefined
                ? {}
                : {
                      publishes:
                          definition.published.to === "universe"
                              ? "universe"
                              : definition.published.to.policy,
                  }),
            attributes: Object.fromEntries([
                ...policies.flatMap((policy) => Object.entries(policy.attributes ?? {})),
                ...Object.entries(definition.attributes ?? {}),
            ]),
            ...(definition.package === undefined ? {} : { package: definition.package }),
            relations: {
                ...ObjectPolicy.representedRelations(represented),
                ...relations,
                ...Object.fromEntries(
                    policies.flatMap((policy) => Object.entries(policy.relations ?? {})),
                ),
            },
            permissions: {
                ...represented?.definition.permissions,
                ...permissions,
                ...derived,
            },
            ...(gate === undefined ? {} : { grantedBy: gate }),
            ...(definition.relationships === undefined
                ? {}
                : { relationships: definition.relationships }),
            ...(definition.reserved === undefined ? {} : { reserved: definition.reserved }),
            ...(roles === undefined ? {} : { roles: { isPublic: roles.isPublic === true } }),
            ...(condition === undefined ? {} : { private: condition }),
            ...(definition.elevated === undefined ? {} : { elevated: definition.elevated }),
            ...(definition.suspended === undefined ? {} : { suspended: definition.suspended }),
            ...(definition.moving === undefined ? {} : { moving: definition.moving }),
            ...(definition.isScope === true || represented?.definition.scope === true
                ? { scope: true }
                : {}),
            ...(definition.partition === true || represented?.definition.partition === true
                ? { partition: true }
                : {}),
            ...(represented?.definition.isGlobal === true ? { isGlobal: true } : {}),
            contributes: [
                ...policies.flatMap((policy) => policy.contributes ?? []),
                ...(definition.contributes ?? []).map((entry) => ({
                    policy: entry.object().policy,
                    relation: entry.relation,
                    ...(entry.members === undefined ? {} : { members: entry.members }),
                })),
            ],
            sets: policies.flatMap((policy) => policy.sets ?? []),
        });
    },

    /** Map each declared relation a type's fields have to its column. */
    fieldRelations(type: ObjectType): Record<string, TableMapping["relations"][string]> {
        const relations: Record<string, TableMapping["relations"][string]> = {};
        for (const [property, field] of Object.entries(type.leaves)) {
            const name = Casing.kebab(field.relationAt(property));
            const isRelation = Object.hasOwn(type.policy.definition.relations, name);
            const column = field.key(property);

            // find a subject or object field's subject by its package, type and scope
            if (isRelation && field.reference === "object") {
                const columns = Field.columnsOf(property);
                relations[name] = {
                    column,
                    subject: {
                        packageId: columns.packageId,
                        type: columns.type,
                        scope: columns.scope,
                        ...(field.isOpen ? { relation: Field.relationColumnOf(property) } : {}),
                    },
                };
            }
            // map a principal reference in the universe
            else if (isRelation && field.type === "reference" && field.principals !== undefined) {
                relations[name] = { column, scope: Scope.universe.id };
            }
            // map a plain reference by identifier, in the universe, the row's scope or across scopes
            else if (isRelation && field.type === "reference" && field.target) {
                const target = field.target();
                const isBeside = ObjectScope.isBeside(type.declared.scope, target.declared.scope);
                relations[name] =
                    target.scope === Scope.universe.id
                        ? { column, scope: Scope.universe.id }
                        : isBeside
                          ? { column }
                          : { column, scope: access.ANY_SCOPE };
            }
        }

        return relations;
    },

    /** List the mappings a type's traits add. */
    traitMappings(type: ObjectType) {
        const object = ObjectPolicy.traitObject(type, type.policy.package.id);

        return type.traits.flatMap(({ trait, options }) =>
            trait.mapping === undefined ? [] : [trait.mapping(options, object)],
        );
    },

    /** Read a represented policy's relations as input. */
    representedRelations(represented: Policy | undefined): Record<string, RelationInput> {
        return Object.fromEntries(
            Object.entries(represented?.definition.relations ?? {}).map(([name, relation]) => [
                name,
                // take the whole relation, granted by none without a permission
                { ...relation, grantedBy: relation.grantedBy ?? null },
            ]),
        );
    },

    /** Describe an object type to its traits. */
    traitObject(type: ObjectType, packageId: PackageId): TraitObject {
        return {
            name: type.name,
            identity: type.identity,
            packageId,
            table: () => type.table,
            type: () => type,
            storage: type.storage,
            isPrincipal: type.represents !== undefined,
            isUniverseOnly: type.isUniverseOnly,
        };
    },
};

/** What a check decides: a subject's permission on an object (Zanzibar Check). */
export const CheckInput = schema.object({
    /** The subject whose access the check decides. */
    subject: Subject,
    /** The permission of the object's type. */
    permission: AccessName,
    /** The object, with access decided in the call's scope. */
    object: ObjectReference,
});

/** What a lookup's check decides: whether the caller may look up subjects on an object. */
export const CheckLookupInput = schema.object({
    /** The object, with access decided in the call's scope. */
    object: ObjectReference,
});

/** A lookup: the subjects of a type with a permission on an object, one page at a time. */
export const LookupInput = schema.object({
    /** The object, with access decided in the call's scope. */
    object: ObjectReference,
    /** The permission of the object's type. */
    permission: AccessName,
    /** The type of the subjects to list, such as users. */
    type: ObjectTypeReference,
    /** The cursor of the page before, absent for the first. */
    cursor: schema.string().exactOptional(),
    /** The most subjects the page lists. */
    limit: schema.int().positive().exactOptional(),
});

/** One page of a lookup's subjects, in subject order. */
export const LookupResult = schema.object({
    /** The subjects on the page. */
    items: schema.array(Subject),
    /** The cursor of the next page, null on the last. */
    cursor: schema.string().nullable(),
});

/** The answer of a check. */
export const CheckResult = schema.object({
    /** Whether the subject has the permission on the object. */
    isAllowed: schema.boolean(),
});
