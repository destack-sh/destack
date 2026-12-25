import { Scope, ObjectReference, ObjectTypeReference, type Subject } from "@destack/sync";
import { SHARE_PERMISSIONS } from "../role/table.ts";
import {
    Condition,
    type JsonCondition,
    Table,
    Placeholder,
    Predicate,
    type RecordImage,
    TABLE,
    type Row,
} from "@destack/db";
import { Snapshot } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { relationsOf, type Policy } from "../declare/policy.ts";
import { PermissionReference } from "../declare/permission.ts";
import {
    type AccessExpression,
    type AttributeType,
    CONTAINED,
    type ConditionExpression,
    subjectSet,
    throughRelations,
    union,
} from "../declare/expression.ts";
import { accepts, type RelationDescription, type SubjectType } from "../declare/subject.ts";
import { installedPackage, INTRINSIC_POLICIES, principal, universe } from "../declare/principal.ts";
import { ACCESS_MAPPINGS, accessTables, decisionTables } from "../replica/replica.ts";
import { type Elevation } from "../context/elevation.ts";
import { accessGrant } from "../grant/table.ts";
import type { accessRelationship } from "../relationship/table.ts";
import type { GrantObject } from "../grant/permission.ts";
import { RolePermission } from "../role/role.ts";
import type { RoleGrant } from "../role/grant.ts";
import { TableMapping, type FieldRelation } from "./mapping.ts";

/** The expressions that read the caller and its request alone, the same on every row. */
const ROWLESS_EXPRESSIONS: ReadonlySet<AccessExpression["kind"]> = new Set([
    "none",
    "context",
    "contained",
    "member",
    "subjectSet",
]);

/** The policies whose scopes their principal owns: the universe and every kind of principal. */
const OWNING_POLICIES = [universe, ...Object.values(principal)];

/** The principals that each stand for one actor, as a person or a program, never a set of them. */
const ACTOR_PRINCIPALS: readonly Policy[] = [
    principal.user,
    principal.machine,
    principal.client,
    principal.device,
    principal.installation,
    principal.agent,
    principal.contact,
    principal.anonymous,
];

/** The feed heartbeats an access replica may miss before it is stale. */
export const LAG_BEATS = 3;

/** How long an access replica stays live without a page: three 10-second beats, in ms. */
const LAG_MILLISECONDS = LAG_BEATS * 10_000;

/** A caller's permitted rows of a set by position, and the next time they change. */
export interface RowAccess {
    /** The positions of the rows the caller has the permission on. */
    readonly permitted: ReadonlySet<number>;
    /** The next time the permitted rows may change. */
    readonly until?: number;
}

/** One scope type on a permission's scope chain and the relations granting the permission there. */
export interface ChainStep {
    /** The scope type. */
    readonly type: Pick<PermissionReference, "packageId" | "type">;
    /** The relations whose relationships on its object grant the permission. */
    readonly relations: readonly string[];
    /** The containment set the permission allows, limited to some principal types when given. */
    readonly contained?: { readonly principals?: readonly ObjectTypeReference[] };
}

/** An arrow from a row, along its columns, to a permission on an object of one type. */
export interface Arrow {
    /** The mapping of the object's type. */
    readonly target: TableMapping;
    /** The permission on the object. */
    readonly permission: string;
    /** The row's column with the object's identifier or key. */
    readonly id: string;
    /** The object's column the row's column matches. */
    readonly key: string;
    /** The scope of every such object, absent for the row's own or the one in its columns. */
    readonly scope?: string;
    /** The row's columns with the object's type and scope, absent for a relation to one type. */
    readonly type?: {
        readonly packageId: string;
        readonly type: string;
        readonly scope: string;
    };
    /** The relation whose relationships lead to the objects, absent for the row's columns. */
    readonly link?: string;
    /** The relations in a column of the row that the arrow holds for, or does not. */
    readonly relation?: {
        readonly column: string;
        readonly names: readonly string[];
        readonly isListed: boolean;
    };
}

/** A permission with those of the same object that its unions take. */
export interface PermissionUnion {
    /** The permissions, any of which allows it. */
    readonly permissions: readonly PermissionReference[];
    /** What allows any of them apart from a role, without what another branch contains. */
    readonly branches: readonly AccessExpression[];
}

/** The permissions that lead to each other, by key. */
export type PermissionCycle = ReadonlyMap<
    string,
    { readonly permission: PermissionReference; readonly mapping: TableMapping }
>;

/** The parameters of a chain replica: the target's chain, its types, and the outside scopes. */
export const ChainParameters = schema.object({
    /** The target's chain, whose objects' universe relationships a chain replica reads. */
    scopes: schema.array(schema.string().min(1)).readonly(),
    /** The object types the target homes and decides, left out of its own scope's rows. */
    local: schema.array(ObjectTypeReference).readonly(),
    /** The scopes the replica reads, each with the object types it propagates. */
    replicated: schema
        .array(
            schema.object({
                /** The replicated scope. */
                scope: schema.string().min(1),
                /** The object types whose rows the scope propagates or stores. */
                types: schema.array(ObjectTypeReference).readonly(),
            }),
        )
        .min(1)
        .readonly(),
    /** The scopes outside the target's chain a follower replicates via the universe. */
    via: schema.array(schema.string().min(1)).readonly(),
    /** The scopes between the outside ones and the universe, as the follower knows them. */
    between: schema.array(schema.string().min(1)).readonly(),
});

/** The parameters of a chain replica. */
export type ChainParameters = schema.Infer<typeof ChainParameters>;

/** A permission another derives from, on its object, by a field relation or on some rows. */
export interface Source {
    /** The permission it derives from. */
    readonly permission: string;
    /** The field relation to the object holding it, absent for the same object. */
    readonly relation?: string;
    /** The condition the deriving object's row meets, absent for every row. */
    readonly where?: Condition;
}

/** The chain a scope's replicas cover: the chain above a home, or a follower's from itself. */
export interface ChainOptions {
    /** The scope's place: its home, storing its rows, or a follower, replicating them. */
    readonly kind: "home" | "follower";
    /** The scope's parent, where its chain continues. */
    readonly parent: string;
}

/** The access model compiled from policies: their types, mappings, permissions and sets. */
export class AccessSchema {
    /** The permission keys owner roles leave out, granted only by expressions and listing roles. */
    readonly reserved: ReadonlySet<string>;

    /** The authentication each elevated permission asks for, by permission key. */
    readonly elevated: ReadonlyMap<string, Elevation>;

    /** The keys of permissions that stay available while a scope is suspended. */
    readonly suspended: ReadonlySet<string>;

    /** The keys of permissions that stay available while a scope moves. */
    readonly moving: ReadonlySet<string>;

    /** Field relations that another relation uses as a subject set. */
    readonly fields: FieldRelation[];

    /** The tables resolving a caller's access reads, whose writes renew it. */
    readonly decidingTables: readonly Table[];

    /** The subject sets that relations accept and roles may bind to. */
    readonly memberships: SubjectType[];

    /** The permissions accepted as subject sets, by the type and relation of each relationship. */
    readonly #implied: Map<string, string[]>;

    /** The permissions accepted as subject sets, by type. */
    readonly #sets: Map<string, PermissionReference[]>;

    /** The permissions accepted as sets on enclosed scopes, by enclosing type and permission. */
    readonly #enclosed: Map<string, PermissionReference[]>;

    /** The role limit checks built so far, by type. */
    readonly #limits = new Map<string, (row: Row) => boolean>();
    /** Whether each permission is decided step by step, by key. */
    readonly #stepped = new Map<string, boolean>();
    /** The permissions known to lead back to themselves through unions alone, by key. */
    readonly #followable = new Set<string>();
    /** The unions flattened so far, by permission. */
    readonly #unions = new Map<string, PermissionUnion>();
    /** The cycles found so far, by permission. */
    readonly #cycles = new Map<string, PermissionCycle>();
    /** The relations to what each type's objects are in, where that can be limited. */
    readonly #containerRelations = new Map<string, readonly string[]>();

    /** The scope types that take subject sets from the scopes enclosing them. */
    readonly #enclosedTypes: Set<string>;

    /** The scope chain steps of permissions read through enclosing scopes, by permission key. */
    readonly #inherited: Map<string, readonly ChainStep[]>;

    /** How long an access replica may go without its home before refusal, in milliseconds. */
    readonly lag: number;

    /** How deep universe subject sets nest, as the universe's chain replica includes them. */
    readonly setDepth: number;

    /** The relations arrows follow, by permission key of their type and name. */
    readonly #arrows = new Set<string>();

    /** The one partition whose scopes' access this database stores, none when absent. */
    readonly partition: string | undefined;

    /** The package serving each type, by type key. */
    readonly #servers: ReadonlyMap<string, PackageId>;

    /** Whether the database stores installations, whose packages' types they act on. */
    readonly #isInstalled: boolean;

    /** The effective expression of each permission read so far, by permission key. */
    readonly #expressions = new Map<string, AccessExpression>();

    /** The scope types each permission reads through, nearest first, by permission key. */
    readonly #paths = new Map<string, readonly (readonly ObjectTypeReference[])[]>();

    /** The types each field relation leads a permission to, by relation and permission. */
    readonly #targets = new Map<string, readonly SubjectType[]>();

    /** The tables the database stores rows of, every mapped one when absent. */
    readonly #tables: ReadonlySet<Table> | undefined;

    /** Whether this database is the home of its grants. */
    readonly isGrantHome: boolean;

    /** The object types whose access rows live in this database, rather than as replicas. */
    readonly local: readonly ObjectTypeReference[];

    /** The object types replicated from scopes above: propagated rows and stored scope types. */
    readonly replicated: readonly ObjectTypeReference[];

    /** The replicated object types whose rows live in a scope. */
    readonly scoped: readonly ObjectTypeReference[];

    /** The policies indexed by package and type. */
    readonly #policies: Map<string, Policy>;

    /** The subject types other types contribute to each open relation, by type and relation. */
    readonly #contributions: Map<string, SubjectType[]>;
    /** The terms other types add to each permission, by type and permission. */
    readonly #terms: Map<string, AccessExpression[]>;

    /** The table mappings indexed by package and type. */
    readonly tableMappings: Map<string, TableMapping>;

    /** Validate the policies, their referenced policies and their tables in this database. */
    constructor(
        policies: readonly Policy[],
        mappings: readonly TableMapping[] = [],
        options: {
            /** How long an access replica stays live without a page, in milliseconds. */
            readonly lag?: number;
            /** The tables whose rows the database replicates from their homes, none when absent. */
            readonly replicated?: ReadonlySet<Table>;
            /** The tables the database stores rows of, every mapped one when absent. */
            readonly tables?: ReadonlySet<Table>;
            /** The one partition whose scopes' access the database stores, else none. */
            readonly partition?: string;
            /** The mappings of the subject set types that permissions grant. */
            readonly sets?: readonly TableMapping[];
            /** The package serving each type, by type key. */
            readonly servers?: ReadonlyMap<string, PackageId>;
        } = {},
    ) {
        // start with empty state, the installations first, as every permission's expression reads them
        this.#servers = options.servers ?? new Map();
        this.#isInstalled = (options.sets ?? []).some((set) => set.policy === installedPackage);
        this.fields = [];
        this.memberships = [];
        this.#implied = new Map<string, string[]>();
        this.#enclosed = new Map<string, PermissionReference[]>();
        this.#enclosedTypes = new Set<string>();
        this.#inherited = new Map<string, readonly ChainStep[]>();

        // start the rest of the state empty
        this.#policies = new Map<string, Policy>();
        this.#contributions = new Map<string, SubjectType[]>();
        this.#terms = new Map<string, AccessExpression[]>();
        this.tableMappings = new Map<string, TableMapping>();

        // register every policy the declared policies reference, by type, the installed packages where installations live
        const installed = this.#isInstalled ? [installedPackage] : [];
        const types = AccessSchema.#collectPolicies([...policies, ...installed]);
        for (const type of types) {
            this.#policies.set(AccessSchema.#policyKey(type), type);
        }

        // add contributing types to open relations, validate every permission and record its arrows
        for (const type of types) {
            this.#registerContributions(type);
        }
        const visiting = new Set<string>();
        const validated = new Set<string>();
        for (const type of types) {
            this.#validatePermissions(type, visiting, validated);
        }

        // index the permissions the policies list as reserved, elevated, administrative or moving
        this.reserved = AccessSchema.#reservedPermissions(types);
        this.elevated = AccessSchema.#elevatedPermissions(types);
        this.suspended = AccessSchema.#listedPermissions(types, "suspended");
        this.moving = AccessSchema.#listedPermissions(types, "moving");
        this.lag = options.lag ?? LAG_MILLISECONDS;
        this.partition = options.partition;
        this.#tables = options.tables;

        // register the declared mappings, the granted sets' and the mappings every database has
        const granted = (options.sets ?? []).filter((set) =>
            this.#policies.has(AccessSchema.#policyKey(set.policy)),
        );
        const declared = [...mappings, ...granted];
        for (const source of [...declared, ...this.#universalMappings(declared)]) {
            this.#registerMapping(source);
        }
        for (const type of types) {
            this.#validateScopeRelations(type);
        }

        // refuse each unreserved permission of one actor at once, as roles would grant it
        const unreserved = types.flatMap((type) => this.#unreservedActorPermissions(type));
        if (unreserved.length > 0) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `roles cannot grant permissions of one actor: reserve '${unreserved.join("', '")}'`,
            );
        }

        // list the types whose access rows this database stores
        const replicated = options.replicated ?? new Set<Table>();
        this.isGrantHome = !replicated.has(accessGrant);
        this.local = this.#localTypes(replicated);
        this.replicated = this.#replicatedTypes(replicated);
        this.scoped = this.#scopedTypes(replicated);

        // expand the subject sets roles may bind to, and measure how deep universe sets nest
        const sets = this.#subjectSets();
        this.#sets = Map.groupBy(
            [...sets.values()].filter((set) => this.#isPermission(set)),
            (set) => ObjectTypeReference.key(set),
        );
        this.setDepth = this.#setDepth();
        this.#expandMemberships(sets);
        this.#registerFieldSets(sets);
        const fieldTables = this.fields.map((field) => field.mapping.table);
        this.decidingTables = [...new Set([...decisionTables, accessGrant, ...fieldTables])];

        // require every declared relation of a mapped type to decide a permission
        this.#requireDeciding(types, sets);
    }

    /** The tables of the mapped types, whose rows the policies' conditions and relations read. */
    get mappedTables(): readonly Table[] {
        return [...new Set([...this.tableMappings.values()].map((mapping) => mapping.table))];
    }

    /** List the mapped tables whose rows policies may read when deciding access to some tables. */
    dependencyTables(tables: Iterable<Table>): readonly Table[] {
        // seed from the policies mapped to the queried tables and field-set tables
        const seeds = new Set<Table>([...tables, ...this.decidingTables]);
        const visited = new Set<Policy>();
        const pending: Policy[] = [];
        for (const mapping of this.tableMappings.values()) {
            if (seeds.has(mapping.table) && !visited.has(mapping.policy)) {
                visited.add(mapping.policy);
                pending.push(mapping.policy);
            }
        }

        // follow policy references and open-relation contributions to closure
        const result = new Set<Table>();
        for (let policy = pending.shift(); policy !== undefined; policy = pending.shift()) {
            const mapped = this.tableMappings.get(AccessSchema.#policyKey(policy));
            if (mapped !== undefined) {
                result.add(mapped.table);
            }

            // enqueue the policies the relations and sets refer to
            const subjects = Object.values(policy.definition.relations).flatMap(
                (relation) => relation.subjects,
            );
            const typed = subjects.flatMap((subject) => {
                const found = this.#policies.get(ObjectTypeReference.key(subject));

                return found === undefined ? [] : [found];
            });
            for (const referenced of [...policy.references, ...typed]) {
                if (!visited.has(referenced)) {
                    visited.add(referenced);
                    pending.push(referenced);
                }
            }

            // enqueue policies contributing to open relations on this policy
            for (const relation of Object.keys(policy.definition.relations)) {
                const key = PermissionReference.key({
                    packageId: policy.definition.packageId,
                    type: policy.definition.name,
                    name: relation,
                });
                for (const contributor of this.#contributions.get(key) ?? []) {
                    const target = this.#policies.get(ObjectTypeReference.key(contributor));
                    if (target !== undefined && !visited.has(target)) {
                        visited.add(target);
                        pending.push(target);
                    }
                }
            }
        }

        return [...result];
    }

    /** Add a contributing type to each open relation it references. */
    #registerContributions(type: Policy): void {
        for (const entry of type.definition.contributes ?? []) {
            // refuse a contribution to a relation that is not open
            const target = this.#policies.get(ObjectTypeReference.key(entry));
            if (target?.definition.relations[entry.relation]?.open !== true) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `${type.name} cannot contribute to '${entry.type}.${entry.relation}': it is not an open relation`,
                );
            }

            // add the contributing type to the relation's subject types
            const key = PermissionReference.key({
                packageId: entry.packageId,
                type: entry.type,
                name: entry.relation,
            });
            const contributed = this.#contributions.get(key) ?? [];
            contributed.push({
                packageId: type.definition.packageId,
                type: type.definition.name,
                ...(entry.members === undefined ? {} : { relation: entry.members }),
            });
            this.#contributions.set(key, contributed);

            // add the contributed terms to the other type's permissions it declares
            for (const [name, term] of Object.entries(entry.permissions ?? {})) {
                if (target === undefined || !Object.hasOwn(target.definition.permissions, name)) {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `${type.name} cannot contribute to '${entry.type}.${name}': it is not a permission`,
                    );
                }
                const permission = PermissionReference.key({ ...entry, name });
                this.#terms.set(permission, [...(this.#terms.get(permission) ?? []), term]);
            }
        }
    }

    /** Validate every permission of a policy, including unused reserved and elevated ones. */
    #validatePermissions(type: Policy, visiting: Set<string>, validated: Set<string>): void {
        // resolve each relation's grant permission and subject types
        const definition = type.definition;
        for (const relation of Object.values(definition.relations)) {
            if (relation.grantedBy !== undefined) {
                this.expression(type.permission(relation.grantedBy));
            }
            for (const subject of relation.subjects) {
                this.#validateSubject(subject);
            }
        }

        // resolve the type's grant, reserved, elevated, suspended and moving permissions
        if (definition.grantedBy !== undefined) {
            this.expression(type.permission(definition.grantedBy));
        }
        for (const name of [
            ...(definition.reserved ?? []),
            ...Object.keys(definition.elevated ?? {}),
            ...(definition.suspended ?? []),
            ...(definition.moving ?? []),
        ]) {
            this.expression(type.permission(name));
        }

        // validate named permissions after resolving the declared relations
        for (const name of Object.keys(definition.permissions)) {
            this.#validate(type.permission(name), visiting, validated);
        }
    }

    /** Report whether this database has a mapped type's table, every one without given tables. */
    hasTable(mapping: TableMapping): boolean {
        return this.#tables?.has(mapping.table) ?? true;
    }

    /** List every database's mappings: scope types onto ancestry, access types onto tables. */
    #universalMappings(mappings: readonly TableMapping[]): TableMapping[] {
        // map scope types this database has no table of onto the ancestry every database has
        const scopes = this.policies()
            .filter(
                (policy) =>
                    policy.definition.scope === true &&
                    !mappings.some((mapping) => AccessSchema.#isSameType(mapping.policy, policy)),
            )
            .map((policy) => TableMapping.ancestry(policy));

        // map access's types onto its tables where no declared type represents them
        const unrepresented = ACCESS_MAPPINGS.filter(
            (mapping) =>
                AccessSchema.#isSameType(
                    this.policy({
                        packageId: mapping.policy.definition.packageId,
                        type: mapping.policy.definition.name,
                    }),
                    mapping.policy,
                ) && !mappings.some((declared) => declared.table === mapping.table),
        );

        return [...scopes, ...unrepresented];
    }

    /** Register a mapping once and validate its columns against its policy. */
    #registerMapping(source: TableMapping): void {
        // require the mapping to reference the registered policy
        const mapping = TableMapping.freeze(source);
        const definition = mapping.policy.definition;
        const registered = this.policy({ packageId: definition.packageId, type: definition.name });
        if (!AccessSchema.#isSameType(registered, mapping.policy)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                "mapping must reference the registered object declaration",
            );
        }

        // refuse a second mapping of the same type
        const key = ObjectTypeReference.key({
            packageId: definition.packageId,
            type: definition.name,
        });
        if (this.tableMappings.has(key)) {
            throw AccessError.of("DECLARATION_BROKEN", `duplicate database mapping: '${key}'`);
        }

        // validate the columns and the compiled expressions before registering
        TableMapping.validate(this, mapping);
        this.#requireCompilable(mapping);
        this.tableMappings.set(key, mapping);
    }

    /** Require each relation to an enclosing scope to accept scope types and map to no field. */
    #validateScopeRelations(type: Policy): void {
        for (const [name, relation] of Object.entries(type.definition.relations)) {
            if (relation.isScope === true) {
                this.#validateScopeRelation(type, name, relation);
            }
        }
    }

    /** List the mapped types whose access rows live in this database. */
    #localTypes(replicated: ReadonlySet<Table>): ObjectTypeReference[] {
        return this.#types(
            (mapping) => !accessTables.includes(mapping.table) && !replicated.has(mapping.table),
        );
    }

    /** List the mapped types whose tables this database replicates: propagated and scope types. */
    #replicatedTypes(replicated: ReadonlySet<Table>): ObjectTypeReference[] {
        return this.#types(
            (mapping) =>
                !accessTables.includes(mapping.table) &&
                this.hasTable(mapping) &&
                (mapping.propagated !== undefined ||
                    (replicated.has(mapping.table) &&
                        mapping.policy.definition.scope === true &&
                        mapping.table !== Scope.table)),
        );
    }

    /** List the replicated types whose rows live in a scope, beside propagated and scope types. */
    #scopedTypes(replicated: ReadonlySet<Table>): ObjectTypeReference[] {
        return this.#types(
            (mapping) =>
                !accessTables.includes(mapping.table) &&
                replicated.has(mapping.table) &&
                mapping.propagated === undefined &&
                mapping.policy.definition.scope !== true &&
                mapping.scope !== undefined,
        );
    }

    /** List the mapped types that match in key order, the same for any order of declaration. */
    #types(matches: (mapping: TableMapping) => boolean): ObjectTypeReference[] {
        const references = [...this.tableMappings.values()].filter(matches).map((mapping) => {
            const { packageId, name } = mapping.policy.definition;
            const reference = { packageId, type: name };

            return [ObjectTypeReference.key(reference), reference] as const;
        });

        return references
            .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([, reference]) => reference);
    }

    /** Collect the subject sets the declared relations accept and the permissions grant, by key. */
    #subjectSets(): Map<string, PermissionReference> {
        // collect the sets the relations accept, declared or contributed to open relations
        const accepted = [
            ...this.policies()
                .flatMap((policy) => Object.values(policy.definition.relations))
                .flatMap((relation) => relation.subjects),
            ...[...this.#contributions.values()].flat(),
        ].flatMap((subject) =>
            subject.relation === undefined
                ? []
                : [
                      {
                          packageId: subject.packageId,
                          type: subject.type,
                          name: subject.relation,
                      },
                  ],
        );

        // collect the sets the permissions grant to their members, the packages' installations among them
        const granted = this.policies().flatMap((policy) => policy.memberSets());
        if (this.#isInstalled) {
            granted.push({ ...installedPackage.typeReference, name: "installation" });
        }

        return new Map(
            [...accepted, ...granted].map((set) => [PermissionReference.key(set), set] as const),
        );
    }

    /** Measure how deep subject sets of universe objects nest, refusing a cycle among them. */
    #setDepth(): number {
        const roots = this.policies().flatMap((policy) =>
            this.#universeSets(policy).map((subject) => this.#nesting(this.policy(subject), [])),
        );

        return Math.max(0, ...roots);
    }

    /** Measure how deep universe subject sets nest below a policy, refusing a cycle. */
    #nesting(policy: Policy, path: readonly Policy[]): number {
        // refuse a set type found again along the path, listing the cycle
        const key = ObjectTypeReference.key(policy.typeReference);
        if (path.some((step) => ObjectTypeReference.key(step.typeReference) === key)) {
            const cycle = [...path, policy].map((step) => step.name).join(" -> ");
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `universe subject sets nest in a cycle: '${cycle}'`,
            );
        }

        // follow each universe set its relations accept
        const deeper = this.#universeSets(policy).map((subject) =>
            this.#nesting(this.policy(subject), [...path, policy]),
        );

        return 1 + Math.max(0, ...deeper);
    }

    /** List the subject sets of universe types a policy's relations accept. */
    #universeSets(policy: Policy): SubjectType[] {
        return Object.values(policy.definition.relations)
            .flatMap((relation) => relation.subjects)
            .filter((subject) => subject.relation !== undefined && this.#isUniverseType(subject));
    }

    /** Report whether a type's objects live in the universe alone, which every chain includes. */
    #isUniverseType(type: Pick<PermissionReference, "packageId" | "type">): boolean {
        const mapping = this.mapping(type);

        return mapping !== undefined && mapping.scope === undefined;
    }

    /** Expand the declared sets and every scope's relations into the memberships roles bind to. */
    #expandMemberships(sets: ReadonlyMap<string, PermissionReference>): void {
        // add every tuple relation of each scope type to the declared sets
        const expanded = new Map(sets);
        for (const policy of this.policies().filter((each) => each.definition.scope === true)) {
            const fields = this.mapping(policy.typeReference)?.relations ?? {};
            const tuples = Object.keys(policy.definition.relations).filter(
                (relation) => !Object.hasOwn(fields, relation),
            );
            for (const relation of tuples) {
                const set = {
                    packageId: policy.definition.packageId,
                    type: policy.definition.name,
                    name: relation,
                };
                expanded.set(PermissionReference.key(set), set);
            }
        }

        // expand each set, including the enclosing sets the expansion adds
        const expandedMembers = new Map<string, PermissionReference>();
        for (const [key, set] of expanded) {
            // expand a scope's contents and a relation's set as they are
            if (
                set.name === CONTAINED ||
                Object.hasOwn(this.policy(set).definition.relations, set.name)
            ) {
                expandedMembers.set(key, set);
            }
            // expand a permission's set through the relations deciding it
            else {
                this.#expandPermissionSet(set, expanded, expandedMembers);
            }
        }

        // record each member as a membership
        for (const member of expandedMembers.values()) {
            this.memberships.push({
                packageId: member.packageId,
                type: member.type,
                relation: member.name,
            });
        }
    }

    /** Expand a permission's set through its deciding relations and the enclosing scopes' sets. */
    #expandPermissionSet(
        set: PermissionReference,
        expanded: Map<string, PermissionReference>,
        expandedMembers: Map<string, PermissionReference>,
    ): void {
        // expand through the relations deciding the permission on the object
        const { relations, enclosing } = this.deciding(this.policy(set).permission(set.name));
        for (const relation of relations) {
            const deciding = { packageId: set.packageId, type: set.type, name: relation };
            const decidingKey = PermissionReference.key(deciding);
            expandedMembers.set(decidingKey, deciding);
            this.#implied.set(decidingKey, [...(this.#implied.get(decidingKey) ?? []), set.name]);
        }

        // and through the same sets of the scopes enclosing it, expanded in turn
        for (const scope of enclosing) {
            const scopeKey = PermissionReference.key(scope);
            this.#enclosed.set(scopeKey, [...(this.#enclosed.get(scopeKey) ?? []), set]);
            this.#enclosedTypes.add(ObjectTypeReference.key(set));
            expanded.set(scopeKey, scope);
        }
    }

    /** Expand subject sets through the fields that store them. */
    #registerFieldSets(sets: ReadonlyMap<string, PermissionReference>): void {
        for (const mapping of this.tableMappings.values()) {
            const definition = mapping.policy.definition;
            for (const [relation, field] of Object.entries(mapping.relations)) {
                const key = PermissionReference.key({
                    packageId: definition.packageId,
                    type: definition.name,
                    name: relation,
                });
                if (sets.has(key)) {
                    AccessSchema.#requireSubjectIndex(mapping, relation, field);
                    this.fields.push({
                        mapping,
                        relation,
                        field,
                        subject: this.onlySubject(mapping.policy, relation),
                    });
                }
            }
        }
    }

    /** Require every declared relation of a mapped type to decide a permission. */
    #requireDeciding(
        types: readonly Policy[],
        sets: ReadonlyMap<string, PermissionReference>,
    ): void {
        const parents = this.#parentRelations();
        const intrinsic = new Set(
            INTRINSIC_POLICIES.map((policy) => AccessSchema.#policyKey(policy)),
        );
        for (const type of types.filter(
            (policy) =>
                !intrinsic.has(AccessSchema.#policyKey(policy)) &&
                this.tableMappings.has(AccessSchema.#policyKey(policy)),
        )) {
            const definition = type.definition;
            const { packageId, name: typeName } = definition;
            const decided = new Set(
                Object.keys(definition.permissions).flatMap((name) =>
                    relationsOf(this.expression({ packageId, type: typeName, name })),
                ),
            );
            for (const name of Object.keys(definition.relations)) {
                const key = PermissionReference.key({
                    packageId: definition.packageId,
                    type: definition.name,
                    name,
                });
                if (!decided.has(name) && !sets.has(key) && !parents.has(key)) {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `relation '${definition.name}.${name}' is unused by any permission`,
                    );
                }
            }
        }
    }

    /** Collect the keys of the mapped relations to an owner parent. */
    #parentRelations(): Set<string> {
        return new Set(
            [...this.tableMappings.values()].flatMap((mapping) =>
                mapping.parent === undefined
                    ? []
                    : [
                          PermissionReference.key({
                              packageId: mapping.policy.definition.packageId,
                              type: mapping.policy.name,
                              name: mapping.parent,
                          }),
                      ],
            ),
        );
    }

    /** Report whether arrows follow a relation of a type, so its tuples lead to other objects. */
    isArrow(type: Pick<PermissionReference, "packageId" | "type">, relation: string): boolean {
        return this.#arrows.has(PermissionReference.key({ ...type, name: relation }));
    }

    /** Read the principal owning a scope, for a permission unless reserved below the universe. */
    owner(scope: ObjectReference, permission: PermissionReference | null): Subject | undefined {
        // own no scope that is no principal, nor a reserved permission below the universe
        const kind = OWNING_POLICIES.find((each) => each.is(scope));
        const isReserved =
            permission !== null && this.reserved.has(PermissionReference.key(permission));
        if (kind === undefined || (kind !== universe && isReserved)) {
            return undefined;
        }

        // own a global scope by its principal's universe reference
        return kind.definition.isGlobal === true ? { ...scope, scope: Scope.universe.id } : scope;
    }

    /** Resolve the policy of a package-qualified object type. */
    policy(reference: Pick<ObjectReference, "packageId" | "type">): Policy {
        const policy = this.#policies.get(ObjectTypeReference.key(reference));
        if (!policy) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `unknown object type ${reference.type} of '${reference.packageId}'`,
            );
        }

        return policy;
    }

    /** Report whether a policy here declares a permission, false for one another store declares. */
    declares(reference: PermissionReference): boolean {
        const policy = this.find(reference);

        return policy !== undefined && Object.hasOwn(policy.definition.permissions, reference.name);
    }

    /** Report whether wildcard role permissions match a permission, as every unreserved one. */
    takesWildcards(permission: PermissionReference): boolean {
        return !this.reserved.has(PermissionReference.key(permission));
    }

    /** Resolve a role permission to the permissions it gives on an object. */
    gives(
        permission: Pick<RolePermission, "packageId" | "type" | "name">,
        object: Pick<ObjectReference, "packageId" | "type">,
    ): PermissionReference[] {
        // take a named permission as it is
        const { packageId, type, name } = permission;
        if (packageId !== null && type !== null) {
            return [{ packageId, type, name }];
        }

        // list the unreserved permissions of the name the wildcard matches
        const matches = (reference: PermissionReference) =>
            (packageId === null || reference.packageId === packageId) &&
            this.takesWildcards(reference);
        const own = { packageId: object.packageId, type: object.type, name };

        return Object.hasOwn(this.policy(own).definition.permissions, name) && matches(own)
            ? [own]
            : this.policies()
                  .filter((policy) => Object.hasOwn(policy.definition.permissions, name))
                  .map((policy) => policy.permission(name))
                  .filter((reference) => matches(reference));
    }

    /** Decide whether a row takes only the roles on itself, building one check per type. */
    isLimited(mapping: TableMapping, row: Row): boolean {
        // reuse the check built before
        const { packageId, name } = mapping.policy.definition;
        const key = ObjectTypeReference.key({ packageId, type: name });
        const check = this.#limits.get(key) ?? AccessSchema.#limit(mapping);
        this.#limits.set(key, check);

        return check(row);
    }

    /** Report whether a type's objects, or anything they are in, can be limited. */
    isLimitable(mapping: TableMapping): boolean {
        return (
            mapping.policy.definition.limit !== undefined ||
            this.containerRelations(mapping).length > 0
        );
    }

    /** List a type's field relations to what its objects are in, where that can be limited. */
    containerRelations(mapping: TableMapping): readonly string[] {
        // reuse the relations found before
        const { packageId, name } = mapping.policy.definition;
        const key = ObjectTypeReference.key({ packageId, type: name });
        const known = this.#containerRelations.get(key);
        if (known !== undefined) {
            return known;
        }

        // keep the relations that lead to a type with a limit
        const relations = AccessSchema.#within(mapping).filter((relation) =>
            this.#leadsToLimit(mapping, relation, new Set()),
        );
        this.#containerRelations.set(key, relations);

        return relations;
    }

    /** List a type's field relations its permissions go through, and its owner parent. */
    static #within(mapping: TableMapping): readonly string[] {
        const through = throughRelations(Object.values(mapping.policy.definition.permissions));
        const parent = Object.hasOwn(mapping.relations, "parent") ? ["parent"] : [];

        return [...new Set([...through, ...parent])].filter((relation) =>
            Object.hasOwn(mapping.relations, relation),
        );
    }

    /** Report whether a relation leads to a type with a limit, however many steps away. */
    #leadsToLimit(mapping: TableMapping, relation: string, seen: Set<TableMapping>): boolean {
        // take a relation to objects of any type
        if (mapping.relations[relation]?.subject !== undefined) {
            return true;
        }

        // follow each type the relation accepts once, but scopes, whose roles these are
        return this.relation(mapping.policy, relation).subjects.some((subject) => {
            // skip a type stored elsewhere, a scope and a type met before
            const target = this.mapping(subject);
            if (
                target === undefined ||
                target.policy.definition.scope === true ||
                seen.has(target)
            ) {
                return false;
            }
            seen.add(target);

            return (
                target.policy.definition.limit !== undefined ||
                AccessSchema.#within(target).some((next) => this.#leadsToLimit(target, next, seen))
            );
        });
    }

    /** Build whether a row takes only the roles bound on itself, by its type's `limit`. */
    static #limit(mapping: TableMapping): (row: Row) => boolean {
        // limit nothing without a condition
        const limit = mapping.policy.definition.limit;
        if (limit === undefined) {
            return () => false;
        }

        // match the condition on the row's columns
        const predicate = mapping.policy.resolve({ kind: "resource", condition: limit });
        const columns = Predicate.rename(predicate, (name) =>
            TableMapping.attribute(mapping, name),
        );
        const match = Predicate.compile(columns, mapping.table);

        return (row) =>
            match({
                field: (name) => row[name],
                placeholder: (name) => {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `role limits cannot read request attributes: '${name}'`,
                    );
                },
                exists: (via) => {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `role limits cannot follow relations: '${via}'`,
                    );
                },
                search: () => {
                    throw AccessError.of("DECLARATION_BROKEN", "role limits cannot search");
                },
            }) === true;
    }

    /** Find a registered type's policy, absent for a type the authorizer does not know. */
    find(reference: Pick<ObjectReference, "packageId" | "type">): Policy | undefined {
        return this.#policies.get(ObjectTypeReference.key(reference));
    }

    /** Resolve the policy of an identifier's type by its prefix, refusing none or several. */
    policyOf(id: Identifier<string>): Policy {
        // match the policies of the identifier's prefix
        const prefix = Identifier.prefix(id);
        const [policy, ...others] = [...this.#policies.values()].filter(
            (each) => each.typeReference.type === prefix,
        );
        if (policy === undefined || others.length > 0) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                policy === undefined
                    ? `type for identifier '${id}' not found`
                    : `several known types have identifiers like '${id}'`,
            );
        }

        return policy;
    }

    /** Return the policies in registration order. */
    policies(): Policy[] {
        return [...this.#policies.values()];
    }

    /** Resolve a permission without accepting inherited JavaScript properties. */
    expression(reference: PermissionReference): AccessExpression {
        // read the expression once per permission
        const key = PermissionReference.key(reference);
        const known = this.#expressions.get(key);
        if (known !== undefined) {
            return known;
        }
        const effective = this.#effective(reference);
        this.#expressions.set(key, effective);

        return effective;
    }

    /** Read a permission's expression, given to the installations of its type's packages too. */
    #effective(reference: PermissionReference): AccessExpression {
        // read the permission's declaration, with its policy's package for a refusal
        const policy = this.policy(reference);
        const { definition } = policy;
        const expression = Object.hasOwn(definition.permissions, reference.name)
            ? definition.permissions[reference.name]
            : undefined;
        if (expression === undefined) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `unknown permission: '${reference.type}.${reference.name}' of package '${policy.package.id}' at '${policy.package.version}'`,
            );
        }
        const terms = this.#terms.get(PermissionReference.key(reference)) ?? [];
        const declared = terms.length === 0 ? expression : union(expression, ...terms);

        // give an unreserved permission to the installations of the packages declaring and serving its type
        if (!this.#isInstalled || definition.reserved?.includes(reference.name) === true) {
            return declared;
        }
        const server = this.#servers.get(ObjectTypeReference.key(reference));
        const packages = new Set([policy.package.id, ...(server === undefined ? [] : [server])]);

        return union(
            declared,
            ...[...packages].map((id) => subjectSet(installedPackage, id, "installation", "chain")),
        );
    }

    /** List the chain subject sets a permission grants on its type's objects in their chain. */
    chainSets(reference: PermissionReference): Extract<AccessExpression, { kind: "subjectSet" }>[] {
        // grant no sets for a permission another store declares, as a role may list one
        if (!this.declares(reference)) {
            return [];
        }

        // follow the permission's unions and the named permissions of its type once each
        const sets: Extract<AccessExpression, { kind: "subjectSet" }>[] = [];
        const seen = new Set<string>([reference.name]);
        const pending = [this.expression(reference)];
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            // take a chain set
            if (expression.kind === "subjectSet" && expression.scope === "chain") {
                sets.push(expression);
            }
            // follow a union's operands
            else if (expression.kind === "union") {
                pending.push(...expression.expressions);
            }
            // follow a named permission of the type once
            else if (expression.kind === "permission" && !seen.has(expression.name)) {
                seen.add(expression.name);
                pending.push(this.expression({ ...reference, name: expression.name }));
            }
        }

        return sets;
    }

    /** Report whether a permission is the same on every row of a scope, decided by it alone. */
    isScopeWide(reference: PermissionReference): boolean {
        // follow the operands and the named permissions of its type once each
        const seen = new Set<string>([reference.name]);
        const pending = [this.expression(reference)];
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            // follow the operands
            if (expression.kind === "union" || expression.kind === "intersection") {
                pending.push(...expression.expressions);
            }
            // follow a named permission once
            else if (expression.kind === "permission") {
                if (!seen.has(expression.name)) {
                    seen.add(expression.name);
                    pending.push(this.expression({ ...reference, name: expression.name }));
                }
            }
            // stop at an expression that reads the row beside its scope
            else if (
                !ROWLESS_EXPRESSIONS.has(expression.kind) &&
                !(expression.kind === "through" && expression.relation === "scope")
            ) {
                return false;
            }
        }

        return true;
    }

    /**
     * Report whether a stored relationship's relation still names its subject's kind.
     *
     * A relationship of an unknown type counts, as only its policy can tell.
     */
    accepts(
        row: Pick<RecordImage<typeof accessRelationship>, "object" | "relation" | "subject">,
    ): boolean {
        // count a role binding, whose role decides what it gives
        const type = this.find(row.object);
        if (row.relation === null || type === undefined) {
            return true;
        }

        // require the relation to accept the subject, as a write does
        return (
            Object.hasOwn(type.definition.relations, row.relation) &&
            accepts(this.relation(type, row.relation), row.subject)
        );
    }

    /** Resolve a declared relation without accepting inherited JavaScript properties. */
    relation(type: Policy, name: string): RelationDescription {
        // read the relation's declaration
        const relation = Object.hasOwn(type.definition.relations, name)
            ? type.definition.relations[name]
            : undefined;
        if (relation === undefined) {
            throw AccessError.of("DECLARATION_BROKEN", `unknown relation: '${name}'`);
        }

        // add the types contributing to an open relation
        if (!relation.open) {
            return relation;
        }
        const key = PermissionReference.key({
            packageId: type.definition.packageId,
            type: type.definition.name,
            name,
        });

        return {
            ...relation,
            subjects: [...relation.subjects, ...(this.#contributions.get(key) ?? [])],
        };
    }

    /** List the types a field relation leads a permission to, any mapped type when open. */
    targets(type: Policy, name: string, permission: string): readonly SubjectType[] {
        // reuse the types listed before
        const { packageId } = type.definition;
        const key = `${PermissionReference.key({ packageId, type: type.name, name })}:${permission}`;
        const known = this.#targets.get(key);
        if (known !== undefined) {
            return known;
        }

        // read the declared and contributed subjects, which a closed relation keeps
        const relation = this.relation(type, name);
        if (!relation.open) {
            this.#targets.set(key, relation.subjects);

            return relation.subjects;
        }

        // keep only contributed subjects and mapped types deciding the permission on an open relation
        const contributed = relation.subjects.filter((subject) =>
            this.declares({ ...subject, name: permission }),
        );
        const mapped = [...this.tableMappings.values()]
            .map((mapping) => mapping.policy.definition)
            .filter((definition) => Object.hasOwn(definition.permissions, permission))
            .map((definition) => ({ packageId: definition.packageId, type: definition.name }))
            .filter(
                (target) =>
                    !contributed.some(
                        (subject) =>
                            subject.packageId === target.packageId && subject.type === target.type,
                    ),
            );

        // keep the contributed subjects first, then the mapped types
        const targets = [...contributed, ...mapped];
        this.#targets.set(key, targets);

        return targets;
    }

    /** Read an object type's table mapping, failing for a type without a mapped table. */
    requireMapping(reference: Pick<PermissionReference, "packageId" | "type">): TableMapping {
        const mapping = this.mapping(reference);
        if (!mapping) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `missing database mapping: ${reference.type}`,
            );
        }

        return mapping;
    }

    /** Read the mapping of an object type's table, absent for a type without a mapped table. */
    mapping(reference: Pick<PermissionReference, "packageId" | "type">): TableMapping | undefined {
        return this.tableMappings.get(ObjectTypeReference.key(reference));
    }

    /** Return the table mappings in registration order. */
    mappings(): TableMapping[] {
        return [...this.tableMappings.values()];
    }

    /** Read what a scope permission grants through a chain: each type and granting relation. */
    inherited(reference: PermissionReference): readonly ChainStep[] {
        // read a permission's chain once, refusing a scope type that encloses itself
        const key = PermissionReference.key(reference);
        const cached = this.#inherited.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const steps = this.#inherit(reference, new Set());
        this.#inherited.set(key, steps);

        return steps;
    }

    /** Walk a permission's chain up its enclosing scopes, refusing one it visits twice. */
    #inherit(reference: PermissionReference, visited: ReadonlySet<string>): ChainStep[] {
        // refuse a permission the walk visited before
        const key = PermissionReference.key(reference);
        if (visited.has(key)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `cyclic scope chain: '${reference.type}.${reference.name}'`,
            );
        }
        const { relations, contained, enclosing } = this.deciding(reference);
        const visiting = new Set([...visited, key]);

        return [
            {
                type: { packageId: reference.packageId, type: reference.type },
                relations,
                ...(contained === undefined ? {} : { contained }),
            },
            ...enclosing.flatMap((permission) => this.#inherit(permission, visiting)),
        ];
    }

    /** List the scope types a permission reads through, nearest first. */
    path(permission: PermissionReference): readonly (readonly ObjectTypeReference[])[] {
        // read the path once per permission, and only its own scope for one another store declares
        const key = PermissionReference.key(permission);
        const known = this.#paths.get(key);
        if (known !== undefined) {
            return known;
        } else if (!this.declares(permission)) {
            return [[]];
        }

        // start at the scope types the permission's objects live in
        const path: ObjectTypeReference[][] = [
            [...(this.policy(permission).definition.scopes ?? [])],
        ];

        // walk the permission's branches, one scope out per scope relation
        const visited = new Set<string>();
        const pending = [{ permission, depth: 0 }];
        for (const { permission: next, depth } of pending) {
            const visit = `${PermissionReference.key(next)} ${depth}`;
            if (visited.has(visit)) {
                continue;
            }
            visited.add(visit);
            const expression = this.expression(next);
            const branches = expression.kind === "union" ? expression.expressions : [expression];
            const policy = this.policy(next);
            for (const branch of branches) {
                // follow another permission of the same object at the same depth
                const relation =
                    branch.kind === "through"
                        ? policy.definition.relations[branch.relation]
                        : undefined;
                if (branch.kind === "permission") {
                    pending.push({ permission: { ...next, name: branch.name }, depth });
                }
                // follow a permission of the enclosing scope one depth out, noting where that scope lives
                else if (branch.kind === "through" && relation?.isScope === true) {
                    const enclosing = this.scopeTypes(policy, branch.relation, branch.permission);
                    const types = (path[depth + 1] ??= []);
                    for (const { packageId, type } of enclosing) {
                        types.push(...(this.policy({ packageId, type }).definition.scopes ?? []));
                        pending.push({
                            permission: { packageId, type, name: branch.permission },
                            depth: depth + 1,
                        });
                    }
                }
            }
        }
        this.#paths.set(key, path);

        return path;
    }

    /** Report whether a permission reads in a scope of a type: its own, or one on its path. */
    readsIn(
        permission: PermissionReference,
        scope: Pick<ObjectTypeReference, "packageId" | "type">,
    ): boolean {
        // read anywhere, in an object of the type itself, or along the path
        const [own = [], ...enclosing] = this.path(permission);
        const isType = (type: Pick<ObjectTypeReference, "packageId" | "type">) =>
            type.packageId === scope.packageId && type.type === scope.type;

        return (
            own.length === 0 ||
            isType(permission) ||
            own.some(isType) ||
            enclosing.some((types) => types.some(isType))
        );
    }

    /** Read the permissions another derives from, only those that apply to an object when given. */
    sources(permission: PermissionReference, object?: GrantObject): readonly Source[] {
        // take each branch of the nested unions deriving from a permission
        const branches = AccessSchema.branches(this.expression(permission));
        const relations = this.mapping(permission)?.relations ?? {};

        return branches
            .flatMap((branch) => AccessSchema.#source(branch, relations))
            .filter(
                ({ where }) => where === undefined || object === undefined || object.matches(where),
            );
    }

    /** Read where a branch derives from: the object, a field relation, or some rows. */
    static #source(
        branch: AccessExpression,
        relations: TableMapping["relations"],
    ): readonly Source[] {
        // derive from a permission on the object
        if (branch.kind === "permission") {
            return [{ permission: branch.name }];
        }
        // derive through a mapped field relation
        else if (
            branch.kind === "through" &&
            !branch.transitive &&
            relations[branch.relation] !== undefined
        ) {
            return [{ permission: branch.permission, relation: branch.relation }];
        }
        // derive from one source on the rows one condition limits
        else if (branch.kind === "intersection" && branch.expressions.length === 2) {
            const [first, second] = branch.expressions;
            const [condition, other] =
                first?.kind === "resource" || first?.kind === "relation"
                    ? [first, second]
                    : [second, first];

            // derive from the other side under a row condition
            if (condition?.kind === "resource" && other !== undefined) {
                return AccessSchema.#source(other, relations).map((source) => ({
                    ...source,
                    where: condition.condition,
                }));
            }
            // derive from the other side under a relation, which the subject's own check requires
            else if (condition?.kind === "relation" && other !== undefined) {
                return AccessSchema.#source(other, relations);
            }
            // derive from no single side
            else {
                return [];
            }
        }
        // derive from no single permission
        else {
            return [];
        }
    }

    /** List the arrows of a branch along a row's columns, one per type and permission. */
    arrows(mapping: TableMapping, branch: AccessExpression): readonly Arrow[] {
        // follow a field to each type its relation leads to
        if (branch.kind === "through" && !branch.transitive) {
            const isDeclared = Object.hasOwn(mapping.policy.definition.relations, branch.relation);
            const field = isDeclared ? mapping.relations[branch.relation] : undefined;
            const types =
                field === undefined
                    ? []
                    : this.targets(mapping.policy, branch.relation, branch.permission);

            return types.flatMap((type): Arrow[] => {
                const target = this.mapping(type);
                if (target === undefined || field === undefined) {
                    return [];
                }

                return [
                    {
                        target,
                        permission: branch.permission,
                        id: field.column,
                        key: field.key ?? target.id,
                        ...(field.scope === undefined ? {} : { scope: field.scope }),
                        ...(field.subject === undefined ? {} : { type: field.subject }),
                    },
                ];
            });
        }
        // follow a reference to every type, by its permission to grant
        else if (branch.kind === "granters") {
            return this.#referenced(mapping, branch.reference, ({ definition }) => [
                { name: definition.grantedBy },
            ]);
        }
        // follow a reference to every other type, by its permission to see the row's relation
        else if (branch.kind === "readers") {
            const { relation: column } = branch;

            return this.#referenced(mapping, branch.reference, (policy) => {
                if (mapping.policy.same(policy)) {
                    return [];
                }
                const { definition, visibility } = policy;
                const concealed = Object.entries(definition.relations).filter(
                    ([, declared]) => declared.concealed === true,
                );
                const names = concealed.map(([name]) => name);
                const open = { column, names, isListed: false };

                return [
                    ...[...new Set([visibility, definition.grantedBy])].map((name) => ({
                        name,
                        relation: open,
                    })),
                    ...concealed.map(([name, declared]) => ({
                        name: declared.grantedBy ?? undefined,
                        relation: { column, names: [name], isListed: true },
                    })),
                ];
            });
        }

        return [];
    }

    /** List the arrows from a type to what its objects are in, where that can be limited. */
    containers(mapping: TableMapping): readonly Arrow[] {
        return this.containerRelations(mapping).flatMap((name) => {
            // take each type of the relation stored here but the scopes, any type of an open one
            const field = TableMapping.field(mapping, name);
            const relation = this.relation(mapping.policy, name);
            const targets =
                relation.open === true
                    ? [...this.tableMappings.values()]
                    : relation.subjects.flatMap((subject) => this.mapping(subject) ?? []);

            return targets
                .filter((target) => target.policy.definition.scope !== true)
                .map((target) => ({
                    target,
                    permission: name,
                    id: field.column,
                    key: target.id,
                    ...(field.scope === undefined ? {} : { scope: field.scope }),
                    ...(field.subject === undefined ? {} : { type: field.subject }),
                }));
        });
    }

    /** List the arrows of a relation without a column, along its relationships, one per type. */
    links(mapping: TableMapping, relation: string, permission: string): readonly Arrow[] {
        return this.relation(mapping.policy, relation).subjects.flatMap((subject): Arrow[] => {
            const target = subject.relation === undefined ? this.mapping(subject) : undefined;

            return target === undefined
                ? []
                : [{ target, permission, id: mapping.id, key: target.id, link: relation }];
        });
    }

    /** List a type and every type its objects may be in, at any depth. */
    enclosing(mapping: TableMapping): readonly TableMapping[] {
        const found = new Set([mapping]);
        for (const each of found) {
            for (const { target, type } of this.containers(each)) {
                if (type === undefined) {
                    found.add(target);
                }
            }
        }

        return [...found];
    }

    /**
     * Report whether a permission is decided step by step, on rows in hand alone.
     *
     * It is where it leads to an object of any type, whose type only a row says.
     */
    isStepped(permission: PermissionReference): boolean {
        // reuse the answer found before
        const start = PermissionReference.key(permission);
        const known = this.#stepped.get(start);
        if (known !== undefined) {
            return known;
        }

        // walk every permission it leads to, and what their objects are in
        const seen = new Set<string>();
        const pending = [permission];
        let isStepped = false;
        for (let next = pending.pop(); next !== undefined && !isStepped; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.mapping(next);
            if (seen.has(key) || mapping === undefined) {
                continue;
            }
            seen.add(key);
            const leaves = AccessSchema.leaves(this.expression(next));
            const arrows = leaves.flatMap((leaf) => this.arrows(mapping, leaf));
            isStepped =
                arrows.some(({ type }) => type !== undefined) || this.isSteppedOpen(mapping);
            pending.push(
                ...arrows.map(({ target, permission: name }) => target.policy.permission(name)),
                ...leaves.flatMap((leaf) =>
                    leaf.kind === "permission" ? [mapping.policy.permission(leaf.name)] : [],
                ),
            );
        }
        this.#stepped.set(start, isStepped);

        return isStepped;
    }

    /** Report whether an object of any type decides if a type's objects are in a limited one. */
    isSteppedOpen(mapping: TableMapping): boolean {
        return this.enclosing(mapping).some((each) =>
            this.containers(each).some(({ type }) => type !== undefined),
        );
    }

    /** Report whether an expression excludes something at any depth. */
    static isExcluding(expression: AccessExpression): boolean {
        return (
            expression.kind === "exclusion" ||
            ((expression.kind === "union" || expression.kind === "intersection") &&
                expression.expressions.some((each) => AccessSchema.isExcluding(each)))
        );
    }

    /** List the operands of an expression at any depth. */
    static leaves(expression: AccessExpression): readonly AccessExpression[] {
        // take the operands of a set
        if (expression.kind === "union" || expression.kind === "intersection") {
            return expression.expressions.flatMap((each) => AccessSchema.leaves(each));
        }
        // take both sides of an exclusion
        else if (expression.kind === "exclusion") {
            const { include, exclude } = expression;

            return [include, exclude].flatMap((each) => AccessSchema.leaves(each));
        } else {
            return [expression];
        }
    }

    /** Report whether a type is another, or its objects may be in that type's at any depth. */
    isInside(mapping: TableMapping, other: TableMapping): boolean {
        return this.enclosing(mapping).includes(other);
    }

    /** List the arrows of a reference to each type stored here by some of its permissions. */
    #referenced(
        mapping: TableMapping,
        reference: string,
        permitted: (policy: Policy) => readonly {
            readonly name: string | undefined;
            readonly relation?: Arrow["relation"];
        }[],
    ): Arrow[] {
        const { id, ...type } = TableMapping.reference(mapping, reference);

        return [...this.tableMappings.values()].flatMap((target) =>
            permitted(target.policy).flatMap(({ name, relation }) =>
                name === undefined
                    ? []
                    : [
                          {
                              target,
                              permission: name,
                              id,
                              key: target.id,
                              type,
                              ...(relation === undefined ? {} : { relation }),
                          },
                      ],
            ),
        );
    }

    /** Flatten a permission's unions, through the named permissions of its type. */
    union(permission: PermissionReference): PermissionUnion {
        // reuse the union flattened before
        const key = PermissionReference.key(permission);
        const known = this.#unions.get(key);
        if (known !== undefined) {
            return known;
        }

        // take each branch of each permission once
        const permissions = this.#united(permission);
        const branches = new Map(
            permissions
                .flatMap((each) => AccessSchema.branches(this.expression(each)))
                .filter(({ kind }) => kind !== "permission")
                .map((branch) => [JSON.stringify(branch), branch] as const),
        );

        // leave out a branch that another one contains, the later of two that contain each other
        const policy = this.policy(permission);
        const all = [...branches.values()];
        const kept = all.filter(
            (branch, index) =>
                !all.some(
                    (other, at) =>
                        at !== index &&
                        this.#isContaining(policy, other, branch) &&
                        (at < index || !this.#isContaining(policy, branch, other)),
                ),
        );
        const flat = { permissions, branches: kept };
        this.#unions.set(key, flat);

        return flat;
    }

    /** List a permission and those of the same object that its unions take. */
    #united(permission: PermissionReference): readonly PermissionReference[] {
        const names = new Set([permission.name]);
        for (const name of names) {
            for (const branch of AccessSchema.branches(this.expression({ ...permission, name }))) {
                if (branch.kind === "permission") {
                    names.add(branch.name);
                }
            }
        }

        return [...names].map((name) => ({ ...permission, name }));
    }

    /** Report whether a branch follows the relation of another, for a permission that takes its. */
    #isContaining(policy: Policy, branch: AccessExpression, other: AccessExpression): boolean {
        // compare branches along the same relation alone
        if (
            branch.kind !== "through" ||
            other.kind !== "through" ||
            branch.relation !== other.relation ||
            branch.transitive !== other.transitive
        ) {
            return false;
        }

        // require the permission on every type that the relation leads to
        return this.targets(policy, branch.relation, other.permission).every((target) => {
            const wider = { ...target, name: branch.permission };

            return (
                this.declares(wider) &&
                this.#united(wider).some(({ name }) => name === other.permission)
            );
        });
    }

    /** List the permissions that lead to a permission and back, none when it is on no cycle. */
    cycle(permission: PermissionReference): PermissionCycle {
        // reuse the cycle found before
        const start = PermissionReference.key(permission);
        const known = this.#cycles.get(start);
        if (known !== undefined) {
            return known;
        }

        // walk every permission this one leads to, noting what leads to each
        const nodes = new Map<string, { permission: PermissionReference; mapping: TableMapping }>();
        const origins = new Map<string, Set<string>>();
        const pending = [permission];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.mapping(next);
            if (nodes.has(key) || mapping === undefined) {
                continue;
            }
            nodes.set(key, { permission: next, mapping });
            for (const target of this.#leads(next, mapping)) {
                const to = PermissionReference.key(target);
                origins.set(to, (origins.get(to) ?? new Set()).add(key));
                pending.push(target);
            }
        }

        // keep those that lead back
        const back = new Set<string>(origins.get(start));
        for (const key of back) {
            for (const origin of origins.get(key) ?? []) {
                back.add(origin);
            }
        }
        const cycle = new Map([...nodes].filter(([key]) => back.has(key)));
        this.#cycles.set(start, cycle);

        return cycle;
    }

    /** Refuse a permission that leads back to itself through a rule that is no union. */
    requireFollowable(permission: PermissionReference): void {
        // pass one checked before
        const start = PermissionReference.key(permission);
        if (this.#followable.has(start)) {
            return;
        }

        // walk every permission it leads to, noting the steps that no union takes
        const leads = new Map<string, ReadonlySet<string>>();
        const single: { readonly from: PermissionReference; readonly to: string }[] = [];
        const pending = [permission];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = PermissionReference.key(next);
            const mapping = this.mapping(next);
            if (leads.has(key) || mapping === undefined) {
                continue;
            }
            const from = next;
            const united = new Set(
                this.#leads(next, mapping).map((each) => PermissionReference.key(each)),
            );
            const all = AccessSchema.leaves(this.expression(next)).flatMap((leaf) =>
                this.#leadsBy(leaf, from, mapping),
            );
            leads.set(key, new Set(all.map((each) => PermissionReference.key(each))));
            single.push(
                ...all
                    .map((target) => PermissionReference.key(target))
                    .filter((to) => !united.has(to))
                    .map((to) => ({ from, to })),
            );
            pending.push(...all);
        }

        // refuse a step that no union takes and that leads back
        for (const { from, to } of single) {
            const reached = new Set([to]);
            for (const each of reached) {
                for (const target of leads.get(each) ?? []) {
                    reached.add(target);
                }
            }
            if (reached.has(PermissionReference.key(from))) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `permission '${from.type}.${from.name}' is invalid: it leads back to itself through a rule that is no union`,
                );
            }
        }
        this.#followable.add(start);
    }

    /** List the permissions that a leaf of a permission's rule leads to in one statement. */
    #leadsBy(
        leaf: AccessExpression,
        permission: PermissionReference,
        mapping: TableMapping,
    ): readonly PermissionReference[] {
        if (leaf.kind === "permission") {
            return [{ ...permission, name: leaf.name }];
        }
        const arrows =
            leaf.kind === "through" && mapping.relations[leaf.relation] === undefined
                ? this.#linked(leaf, mapping)
                : this.arrows(
                      mapping,
                      leaf.kind === "through" ? { ...leaf, transitive: false } : leaf,
                  );

        return arrows
            .filter(({ type }) => type === undefined)
            .map((arrow) => arrow.target.policy.permission(arrow.permission));
    }

    /** List the arrows of a rule along relationships, none for the relation to a scope. */
    #linked(
        { relation, permission }: Extract<AccessExpression, { kind: "through" }>,
        mapping: TableMapping,
    ): readonly Arrow[] {
        const { relations } = mapping.policy.definition;
        const isScope = relations[relation]?.isScope === true;

        return isScope || !Object.hasOwn(relations, relation)
            ? []
            : this.links(mapping, relation, permission);
    }

    /** List the permissions that a permission's union branches lead to. */
    #leads(permission: PermissionReference, mapping: TableMapping): PermissionReference[] {
        return AccessSchema.branches(this.expression(permission)).flatMap((branch) =>
            branch.kind === "permission"
                ? [{ ...permission, name: branch.name }]
                : this.arrows(mapping, branch)
                      .filter(({ type }) => type === undefined)
                      .map((arrow) => arrow.target.policy.permission(arrow.permission)),
        );
    }

    /** Flatten an expression's nested unions into their branches. */
    static branches(expression: AccessExpression): readonly AccessExpression[] {
        return expression.kind === "union"
            ? expression.expressions.flatMap((branch) => AccessSchema.branches(branch))
            : [expression];
    }

    /** Read the object a row's field relation references, absent when the field is empty. */
    async related(
        snapshot: Snapshot,
        mapping: TableMapping,
        relation: string,
        row: Row,
    ): Promise<ObjectReference | undefined> {
        // read the related identifier, or the key the subject holds
        const field = mapping.relations[relation];
        if (field === undefined) {
            throw AccessError.of("DECLARATION_BROKEN", `'${relation}' is not a field relation`);
        }
        const value = row[field.column];
        if (value === null || value === undefined) {
            return undefined;
        } else if (typeof value !== "string") {
            throw new TypeError(`field ${field.column} is not an identifier`);
        }

        // read the one subject type's object holding a key, none when nobody holds it
        if (field.key !== undefined) {
            const only = this.onlySubject(mapping.policy, relation);
            const target = this.requireMapping(only);
            const within =
                target.scope === undefined
                    ? Scope.universe.id
                    : (field.scope ?? TableMapping.scope(mapping, row));
            const [held] = await TableMapping.read(snapshot, target, within, [value], field.key);

            return held === undefined
                ? undefined
                : {
                      ...only,
                      scope: TableMapping.scope(target, held),
                      id: TableMapping.text(held, target.id),
                  };
        }
        // type an identifier by the one type the relation accepts
        else if (field.subject === undefined) {
            const only = this.onlySubject(mapping.policy, relation);

            return {
                packageId: only.packageId,
                type: only.type,
                scope: field.scope ?? TableMapping.scope(mapping, row),
                id: value,
            };
        }
        // or by the row's columns
        else {
            const typed = field.subject;

            return {
                packageId: PackageId.parse(row[typed.packageId]),
                type: TableMapping.text(row, typed.type),
                scope: TableMapping.text(row, typed.scope),
                id: value,
            };
        }
    }

    /** Require a mapping to supply the trees and reference columns its expressions need. */
    #requireCompilable(mapping: TableMapping): void {
        const pending = Object.values(mapping.policy.definition.permissions);
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            if (expression.kind === "union" || expression.kind === "intersection") {
                pending.push(...expression.expressions);
            } else if (expression.kind === "exclusion") {
                pending.push(expression.include, expression.exclude);
            } else if (
                expression.kind === "through" &&
                expression.transitive &&
                !TableMapping.selfRelations(mapping).includes(expression.relation)
            ) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `transitive relation '${expression.relation}' is invalid: must relate the type to itself`,
                );
            } else if (
                (expression.kind === "granters" || expression.kind === "readers") &&
                mapping.references?.[expression.reference] === undefined
            ) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `unmapped reference: '${expression.reference}'`,
                );
            }
        }
    }

    /** List the types a relation leads to for a permission. */
    scopeTypes(type: Policy, name: string, permission: string): readonly SubjectType[] {
        // follow a relation to its declared subject types
        const relation = this.relation(type, name);
        if (relation.isScope !== true || relation.subjects.length > 0) {
            return relation.subjects;
        }

        // follow the scope of any type to each scope type declaring the permission
        return [...this.#policies.values()]
            .filter(
                (policy) =>
                    policy.definition.scope === true &&
                    Object.hasOwn(policy.definition.permissions, permission),
            )
            .map((policy) => ({ packageId: policy.definition.packageId, type: policy.name }));
    }

    /** List the scope types an arrow to an enclosing scope follows along a chain, nearest first. */
    enclosingTypes(
        type: Policy,
        expression: Extract<AccessExpression, { kind: "through" }>,
        chain: readonly Pick<ObjectReference, "packageId" | "type">[],
    ): readonly SubjectType[] {
        // take the one declared scope type
        const types = this.scopeTypes(type, expression.relation, expression.permission);
        const relation = this.relation(type, expression.relation);
        if (relation.subjects.length === 1) {
            return types;
        }

        // take only the nearest scope's type among several or any
        const [nearest] = chain;

        return types.filter(
            (scope) =>
                nearest !== undefined &&
                scope.packageId === nearest.packageId &&
                scope.type === nearest.type,
        );
    }

    /** Read the one subject type a relation accepts, refusing a relation accepting several. */
    onlySubject(type: Policy, name: string): SubjectType {
        const [only, ...others] = this.relation(type, name).subjects;
        if (only === undefined || others.length > 0) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `relation '${type.definition.name}#${name}' needs exactly one subject type`,
            );
        }

        return only;
    }

    /** Require a scope relation to accept plain scope types only, stored outside fields. */
    #validateScopeRelation(type: Policy, name: string, relation: RelationDescription): void {
        // require plain scope types, without relations or wildcards
        const isScopeTypes = relation.subjects.every(
            (scope) =>
                scope.relation === undefined &&
                scope.wildcard !== true &&
                this.policy(scope).definition.scope === true,
        );
        if (!isScopeTypes) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `'${type.name}.${name}' is a scope relation: it accepts scope types only`,
            );
        }
        if (
            this.mapping({ packageId: type.definition.packageId, type: type.name })?.relations[name]
        ) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `'${type.name}.${name}' is a scope relation: a field cannot store it`,
            );
        }
    }

    /** List each unreserved permission of one actor on the row, with its relation. */
    #unreservedActorPermissions(type: Policy): string[] {
        // read the relations the type's rows store in fields, none for an unmapped type
        const mapping = this.mapping({ packageId: type.definition.packageId, type: type.name });
        if (mapping === undefined) {
            return [];
        }

        // list each permission of one actor a role would grant, but the share verbs of a shared type
        return Object.entries(type.definition.permissions).flatMap(([name, expression]) => {
            // find the actor and the permission's key
            const relation = this.#actorRelation(type, mapping, expression, new Set([name]));
            const key = PermissionReference.key({
                packageId: type.definition.packageId,
                type: type.name,
                name,
            });

            // leave out the share verbs, which share roles give by design
            const isShared =
                type.definition.roles !== undefined &&
                SHARE_PERMISSIONS.some((share) => share === name);

            return relation === undefined || isShared || this.reserved.has(key)
                ? []
                : [`${type.name}.${name} through ${relation}`];
        });
    }

    /** Find the relation by which an expression requires one actor on the row, absent for none. */
    #actorRelation(
        type: Policy,
        mapping: TableMapping,
        expression: AccessExpression,
        visiting: Set<string>,
    ): string | undefined {
        // require the actor a field of fixed principal types names
        if (expression.kind === "relation") {
            const declared = type.definition.relations[expression.name];
            const subjects = declared?.subjects ?? [];
            const isActor =
                mapping.relations[expression.name] !== undefined &&
                declared?.open !== true &&
                subjects.length > 0 &&
                subjects.every((subject) => AccessSchema.#isActor(subject));

            return isActor ? expression.name : undefined;
        }
        // require the row's own principal
        else if (expression.kind === "self") {
            return "self";
        }
        // require what the aliased permission requires, once, as a cycle requires no actor
        else if (expression.kind === "permission") {
            const aliased = type.definition.permissions[expression.name];
            if (aliased === undefined || visiting.has(expression.name)) {
                return undefined;
            }

            return this.#actorRelation(
                type,
                mapping,
                aliased,
                new Set([...visiting, expression.name]),
            );
        }
        // require an actor when any part of an intersection does
        else if (expression.kind === "intersection") {
            return expression.expressions
                .map((each) => this.#actorRelation(type, mapping, each, visiting))
                .find((relation) => relation !== undefined);
        }
        // require what the kept part of an exclusion requires
        else if (expression.kind === "exclusion") {
            return this.#actorRelation(type, mapping, expression.include, visiting);
        }
        // require an actor through a union only when every branch does
        else if (expression.kind === "union") {
            const relations = expression.expressions.map((each) =>
                this.#actorRelation(type, mapping, each, visiting),
            );

            return relations.every((relation) => relation !== undefined) ? relations[0] : undefined;
        }
        // require no actor through a chain, a condition, a set or nothing
        else {
            return undefined;
        }
    }

    /** Report whether a subject type is one actor: a direct principal, never a set or everyone. */
    static #isActor(subject: SubjectType): boolean {
        return (
            subject.relation === undefined &&
            subject.wildcard !== true &&
            ACTOR_PRINCIPALS.some(
                (each) =>
                    each.definition.packageId === subject.packageId && each.name === subject.type,
            )
        );
    }

    /** Require a subject type to refer to a registered type and one of its relations. */
    #validateSubject(subject: SubjectType): void {
        // resolve the relation of a subject set
        const type = this.policy(subject);
        if (subject.relation !== undefined) {
            if (subject.wildcard) {
                throw AccessError.of("DECLARATION_BROKEN", "a subject set cannot be a wildcard");
            }
            // accept a scope's contents, a relation, or a permission the object's relations decide
            if (subject.relation === CONTAINED) {
                if (type.definition.scope !== true) {
                    throw AccessError.of("DECLARATION_BROKEN", `scope '${type.name}' is empty`);
                }
            } else if (!Object.hasOwn(type.definition.relations, subject.relation)) {
                this.deciding(type.permission(subject.relation));
            } else {
                this.relation(type, subject.relation);
            }
        }
    }

    /** List the chain objects deciding an arrow to the enclosing scope. */
    chainSteps(
        policy: Policy,
        expression: Extract<AccessExpression, { kind: "through" }>,
        chain: readonly ObjectReference[],
    ): readonly (Omit<ChainStep, "type"> & { readonly object: ObjectReference })[] {
        return this.enclosingTypes(policy, expression, chain)
            .flatMap((type) =>
                this.inherited({
                    packageId: type.packageId,
                    type: type.type,
                    name: expression.permission,
                }),
            )
            .flatMap(({ type, relations, contained }) => {
                const object = chain.find(
                    (link) => link.packageId === type.packageId && link.type === type.type,
                );
                const isDeciding = relations.length > 0 || contained !== undefined;

                return object === undefined || !isDeciding
                    ? []
                    : [{ object, relations, ...(contained === undefined ? {} : { contained }) }];
            });
    }

    /** List the permissions of the scope types an arrow to the enclosing scope follows. */
    #enclosingPermissions(
        policy: Policy,
        expression: Extract<AccessExpression, { kind: "through" }>,
    ): PermissionReference[] {
        const { relation, permission } = expression;

        return this.scopeTypes(policy, relation, permission).map((scope) => {
            // expand a permission that is exactly one field relation as that relation
            const granted = this.policy(scope).definition.permissions[permission];
            const isField =
                granted?.kind === "relation" &&
                this.mapping(scope)?.relations[granted.name] !== undefined;

            return {
                packageId: scope.packageId,
                type: scope.type,
                name: isField ? granted.name : permission,
            };
        });
    }

    /** Refuse deciding a chain permission by a field or scope chain relation. */
    #requireRelationships(reference: PermissionReference, name: string): void {
        const isScope = this.policy(reference).definition.relations[name]?.isScope === true;
        const isField = this.mapping(reference)?.relations[name] !== undefined;
        if (isScope || isField) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `'${reference.type}.${reference.name}' cannot use '${name}': it is a '${isScope ? "scope" : "field"}' relation`,
            );
        }
    }

    /** Read what decides a chain permission: object relations and enclosing scope permissions. */
    deciding(reference: PermissionReference): {
        readonly relations: readonly string[];
        readonly contained?: ChainStep["contained"];
        readonly enclosing: readonly PermissionReference[];
    } {
        // collect the relations and enclosing sets of the permission's unions and named permissions
        const policy = this.policy(reference);
        const relations = new Set<string>();
        let contained: ChainStep["contained"];
        const enclosing: PermissionReference[] = [];
        const seen = new Set<string>();
        const pending = [this.expression(reference)];
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            if (expression.kind === "none") {
                continue;
            }
            // take a relation stored in relationships
            else if (expression.kind === "relation") {
                this.#requireRelationships(reference, expression.name);
                relations.add(expression.name);
            }
            // take the scope's containment set, of any principal or of the named types
            else if (expression.kind === "contained") {
                const { principals } = expression;
                contained =
                    principals === undefined ||
                    (contained !== undefined && contained.principals === undefined)
                        ? {}
                        : { principals: [...(contained?.principals ?? []), ...principals] };
            }
            // follow a union's operands
            else if (expression.kind === "union") {
                pending.push(...expression.expressions);
            }
            // follow a named permission once
            else if (expression.kind === "permission" && !seen.has(expression.name)) {
                seen.add(expression.name);
                pending.push(this.expression(policy.permission(expression.name)));
            }
            // skip a named permission followed before, and a subject set, which grants the scope's own row alone
            else if (expression.kind === "permission" || expression.kind === "subjectSet") {
                continue;
            }
            // follow the scope enclosing the object
            else if (
                expression.kind === "through" &&
                policy.definition.relations[expression.relation]?.isScope === true
            ) {
                enclosing.push(...this.#enclosingPermissions(policy, expression));
            }
            // refuse what relationships on the chain cannot decide
            else {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `'${reference.type}.${reference.name}' is a chain permission: it can use relations only`,
                );
            }
        }

        return {
            relations: [...relations],
            ...(contained === undefined ? {} : { contained }),
            enclosing,
        };
    }

    /** List the permissions accepted as sets on a type's enclosed scopes. */
    enclosed(
        reference: Pick<PermissionReference, "packageId" | "type">,
        set: string,
    ): readonly PermissionReference[] {
        return this.#enclosed.get(PermissionReference.key({ ...reference, name: set })) ?? [];
    }

    /** Report whether scopes of a type take subject sets from the scopes enclosing them. */
    isEnclosed(reference: Pick<PermissionReference, "packageId" | "type">): boolean {
        return this.#enclosedTypes.has(ObjectTypeReference.key(reference));
    }

    /** List the permissions accepted as subject sets on a type that a role grant gives. */
    sets(grant: RoleGrant, type: Pick<PermissionReference, "packageId" | "type">): string[] {
        const sets = this.#sets.get(ObjectTypeReference.key(type)) ?? [];

        return sets
            .filter((set) => {
                // give an owner every unreserved set, and others their named or wildcard ones
                const key = PermissionReference.key(set);
                const keys = this.takesWildcards(set) ? RolePermission.references(set) : [key];

                return grant.isOwner && !this.reserved.has(key)
                    ? true
                    : grant.permissions.some(
                          (permission) =>
                              (permission.mode ?? "allowed") === "allowed" &&
                              keys.includes(RolePermission.reference(permission)),
                      );
            })
            .map((set) => set.name);
    }

    /** Report whether a subject set names a permission of a known type. */
    #isPermission(set: PermissionReference): boolean {
        const policy = this.#policies.get(ObjectTypeReference.key(set));

        return policy !== undefined && Object.hasOwn(policy.definition.permissions, set.name);
    }

    /** List the permissions accepted as sets that a relationship makes its subject a member of. */
    implied(
        reference: Pick<PermissionReference, "packageId" | "type">,
        relation: string,
    ): readonly string[] {
        return this.#implied.get(PermissionReference.key({ ...reference, name: relation })) ?? [];
    }

    /** Resolve all expressions, recursing only in explicit ancestor traversal. */
    #validate(reference: PermissionReference, visiting: Set<string>, validated: Set<string>): void {
        // skip permissions already validated in an earlier traversal
        const key = PermissionReference.key(reference);
        if (validated.has(key)) {
            return;
        }
        // detect recursion by the complete permission reference
        else if (visiting.has(key)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `cyclic permission: '${reference.type}.${reference.name}'`,
            );
        }

        // retain the named permission on the active path while checking its expression
        visiting.add(key);
        this.#validateExpression(
            this.policy(reference),
            this.expression(reference),
            visiting,
            validated,
        );
        visiting.delete(key);
        validated.add(key);
    }

    /** Resolve references and scalar comparisons within a declared expression. */
    #validateExpression(
        type: Policy,
        root: AccessExpression,
        visiting: Set<string>,
        validated: Set<string>,
    ): void {
        const pending = [root];
        for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
            switch (expression.kind) {
                case "none":
                case "granters":
                case "readers":
                case "contained":
                case "member":
                    break;
                case "subjectSet":
                    this.relation(this.policy(expression.object), expression.relation);
                    break;
                case "self":
                    AccessSchema.#validateSelf(type);
                    break;
                case "union":
                case "intersection":
                    pending.push(...expression.expressions);
                    break;
                case "exclusion":
                    pending.push(expression.include, expression.exclude);
                    break;
                case "relation":
                    this.relation(type, expression.name);
                    break;
                case "permission":
                    this.#validate(type.permission(expression.name), visiting, validated);
                    break;
                case "resource":
                case "context":
                    AccessSchema.#validateCondition(expression, type);
                    break;
                case "through":
                    this.#registerThrough(type, expression, visiting, validated);
                    break;
            }
        }
    }

    /** Require a type allowing itself to be a principal type. */
    static #validateSelf(type: Policy): void {
        const { packageId, name } = type.definition;
        if (!TableMapping.isPrincipalType({ packageId, type: name })) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `'${name}' is not a principal, so self allows no one`,
            );
        }
    }

    /** Require an arrow to lead to plain types with the permission, and record its relation. */
    #registerThrough(
        type: Policy,
        expression: Extract<AccessExpression, { kind: "through" }>,
        visiting: Set<string>,
        validated: Set<string>,
    ): void {
        // follow the relation to plain objects of types declaring the permission
        const definition = type.definition;
        const relation = this.relation(type, expression.relation);
        this.#arrows.add(
            PermissionReference.key({
                packageId: definition.packageId,
                type: definition.name,
                name: expression.relation,
            }),
        );
        for (const subject of this.scopeTypes(type, expression.relation, expression.permission)) {
            // refuse an arrow to a subject set or a wildcard
            if (subject.relation !== undefined || subject.wildcard) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `an arrow requires plain object subjects: '${expression.relation}'`,
                );
            }

            // require ancestor traversal to stay within a single object type
            if (
                expression.transitive &&
                (relation.subjects.length !== 1 ||
                    subject.packageId !== definition.packageId ||
                    subject.type !== definition.name)
            ) {
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    "ancestor traversal requires a same-type relation",
                );
            }

            // require a permission of the enclosing scope that its chain's relationships decide
            if (definition.relations[expression.relation]?.isScope === true) {
                this.inherited({
                    packageId: subject.packageId,
                    type: subject.type,
                    name: expression.permission,
                });
            }

            // skip contributed subjects on an open relation that do not declare this permission
            if (
                relation.open === true &&
                !this.declares({
                    packageId: subject.packageId,
                    type: subject.type,
                    name: expression.permission,
                })
            ) {
                continue;
            }

            // resolve the referenced permission on the related type
            this.#validate(
                {
                    packageId: subject.packageId,
                    type: subject.type,
                    name: expression.permission,
                },
                visiting,
                validated,
            );
        }
    }

    /** Validate a grant's condition against the type's attributes. */
    static validateGrant(where: JsonCondition, type: Policy): void {
        // refuse an attribute the type does not declare
        const undeclared = AccessSchema.#attributes(where).find(
            (name) => !Object.hasOwn(type.definition.attributes, name),
        );
        if (undeclared !== undefined) {
            throw AccessError.of(
                "PERMISSION_INVALID",
                `condition is invalid: '${type.definition.name}' declares no attribute '${undeclared}'`,
            );
        }

        // check the values against the attribute types
        AccessSchema.#validateCondition({ kind: "resource", condition: where }, type, false);
    }

    /** List the attributes a condition reads. */
    static #attributes(where: JsonCondition): string[] {
        return Object.entries(where).flatMap(([name, entry]) => {
            // read nested conditions
            if (name === "AND" || name === "OR" || name === "NOT") {
                const nested: readonly unknown[] = Array.isArray(entry) ? entry : [entry];

                return nested.flatMap((each) =>
                    AccessSchema.#attributes(Condition.schema.parse(each)),
                );
            }

            return [name];
        });
    }

    /** Require a condition to read declared attributes and compare values of their type. */
    static #validateCondition(
        expression: ConditionExpression,
        type: Policy,
        isPlaceholding = true,
    ): void {
        // read the object's or the request's attributes
        const isObject = expression.kind === "resource";
        const definition = type.definition;
        const predicate = type.resolve(expression);

        // refuse relations and undeclared attributes, which resolve as relations
        const [relation] = Predicate.relations(predicate);
        if (relation !== undefined && Object.hasOwn(definition.relations, relation.via)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `policy conditions cannot follow relations: '${relation.via}'`,
            );
        } else if (relation !== undefined) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `undeclared '${isObject ? "object" : "request"}' attribute: '${relation.via}'`,
            );
        }

        // compare values of each attribute's type
        AccessSchema.#validatePredicate(
            predicate,
            isObject ? definition.attributes : definition.context,
            isObject && isPlaceholding ? definition.context : undefined,
        );
    }

    /** Require comparisons with values of each attribute's declared type, ordering only numbers. */
    static #validatePredicate(
        predicate: Predicate,
        declared: Readonly<Record<string, AttributeType>>,
        placeholders: Readonly<Record<string, AttributeType>> | undefined,
    ): void {
        switch (predicate.kind) {
            case "compare":
                AccessSchema.#validateCompare(predicate, declared, placeholders);
                break;
            case "oneOf":
                AccessSchema.#validateListed(predicate, declared);
                break;
            case "missing":
                AccessSchema.#attributeType(predicate.name, declared);
                break;
            case "has":
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    "list match is invalid: no attribute is a list",
                );
            case "like":
                // require a text attribute for a pattern
                if (AccessSchema.#attributeType(predicate.name, declared) !== "string") {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        "pattern applies to text attributes only",
                    );
                }
                break;
            case "characters":
                // require a text attribute for a character set
                if (AccessSchema.#attributeType(predicate.name, declared) !== "string") {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        "character set applies to text attributes only",
                    );
                }
                break;
            case "length":
                // require a text attribute, and compare its length as a number
                if (AccessSchema.#attributeType(predicate.name, declared) !== "string") {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        "length applies to text attributes only",
                    );
                }
                AccessSchema.#validatePredicate(
                    predicate.predicate,
                    { ...declared, [predicate.name]: "number" },
                    placeholders,
                );
                break;
            case "all":
            case "any":
                for (const nested of predicate.predicates) {
                    AccessSchema.#validatePredicate(nested, declared, placeholders);
                }
                break;
            case "not":
                AccessSchema.#validatePredicate(predicate.predicate, declared, placeholders);
                break;
            case "exists":
                throw AccessError.of(
                    "DECLARATION_BROKEN",
                    `policy conditions cannot follow relations: '${predicate.via}'`,
                );
            case "search":
                throw AccessError.of("DECLARATION_BROKEN", "policy conditions cannot search");
        }
    }

    /** Require a comparison with a value or attribute of the same type, ordering only numbers. */
    static #validateCompare(
        predicate: Extract<Predicate, { readonly kind: "compare" }>,
        declared: Readonly<Record<string, AttributeType>>,
        placeholders: Readonly<Record<string, AttributeType>> | undefined,
    ): void {
        // read the value's type from the value or its placeholder's request attribute
        const value = predicate.value;
        const valueType =
            value instanceof Placeholder
                ? AccessSchema.#placeholderType(value.placeholder, placeholders)
                : typeof value === "object"
                  ? AccessSchema.#attributeType(value.field, declared)
                  : typeof value;
        const isOrdered = predicate.operator !== "eq" && predicate.operator !== "ne";
        const attribute = AccessSchema.#attributeType(predicate.name, declared);

        // order only numbers
        if (isOrdered && attribute !== "number") {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `ordered comparisons require a number attribute: '${predicate.name}'`,
            );
        }
        // compare only values of the attribute's type
        else if (valueType !== attribute) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `comparisons require a '${attribute}' value: '${predicate.name}'`,
            );
        }
    }

    /** Require listed values of the attribute's type. */
    static #validateListed(
        predicate: Extract<Predicate, { readonly kind: "oneOf" }>,
        declared: Readonly<Record<string, AttributeType>>,
    ): void {
        // refuse a listed value of another type
        const attribute = AccessSchema.#attributeType(predicate.name, declared);
        if (predicate.values.some((value) => typeof value !== attribute)) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `listed values require '${attribute}' values: '${predicate.name}'`,
            );
        }
    }

    /** Read a declared attribute's type. */
    static #attributeType(
        name: string,
        declared: Readonly<Record<string, AttributeType>>,
    ): AttributeType {
        const type = Object.hasOwn(declared, name) ? declared[name] : undefined;
        if (type === undefined) {
            throw AccessError.of("DECLARATION_BROKEN", `undeclared attribute: '${name}'`);
        }

        return type;
    }

    /** Read the type of the request attribute a placeholder reads. */
    static #placeholderType(
        name: string,
        placeholders: Readonly<Record<string, AttributeType>> | undefined,
    ): AttributeType {
        // refuse placeholders in request conditions, which read request attributes directly
        if (placeholders === undefined) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `request conditions cannot read placeholders: '${name}'`,
            );
        } else if (!Object.hasOwn(placeholders, name)) {
            throw AccessError.of("DECLARATION_BROKEN", `undeclared request attribute: '${name}'`);
        }

        return AccessSchema.#attributeType(name, placeholders);
    }

    /** Collect every policy the declared ones refer to, one per type, with intrinsic policies. */
    static #collectPolicies(policies: readonly Policy[]): Policy[] {
        // include every policy the declared policies reference
        const byType = new Map<string, Policy>();
        const visited = new Set<Policy>();
        const pending = [...policies];
        for (let type = pending.shift(); type !== undefined; type = pending.shift()) {
            if (visited.has(type)) {
                continue;
            }
            visited.add(type);
            pending.push(...type.references);

            // take one policy per type, a representing one over the intrinsic one
            const existing = byType.get(AccessSchema.#policyKey(type));
            if (existing === undefined || INTRINSIC_POLICIES.includes(existing)) {
                byType.set(AccessSchema.#policyKey(type), type);
            }
        }

        return [
            ...INTRINSIC_POLICIES.filter((type) => !byType.has(AccessSchema.#policyKey(type))),
            ...byType.values(),
        ];
    }

    /** Index the authentication each elevated permission asks for by permission key. */
    static #elevatedPermissions(types: readonly Policy[]): Map<string, Elevation> {
        return new Map(
            types.flatMap((type) =>
                Object.entries(type.definition.elevated ?? {}).map(([name, elevation]) => [
                    PermissionReference.key(type.permission(name)),
                    elevation,
                ]),
            ),
        );
    }

    /** Require an index on the column of a field storing a subject set. */
    static #requireSubjectIndex(
        mapping: TableMapping,
        relation: string,
        field: FieldRelation["field"],
    ): void {
        // find an index or unique constraint leading with the column
        const subjectColumn = TableMapping.column(mapping.table, field.column);
        const isIndexed = mapping.table[TABLE]
            .constraints("sqlite")
            .some(
                (constraint) =>
                    (constraint.kind === "index" || constraint.kind === "unique") &&
                    constraint.columns[0] === subjectColumn,
            );

        // require an index or the primary key
        if (!isIndexed && subjectColumn.definition.primaryKey !== true) {
            throw AccessError.of(
                "DECLARATION_BROKEN",
                `subject set '${mapping.policy.definition.name}#${relation}' needs an index on ${field.column}`,
            );
        }
    }

    /** Collect the keys of the permissions policies list as reserved, administrative or moving. */
    static #listedPermissions(
        types: readonly Policy[],
        list: "reserved" | "suspended" | "moving",
    ): Set<string> {
        return new Set(
            types.flatMap((type) =>
                (type.definition[list] ?? []).map((name) =>
                    PermissionReference.key({
                        packageId: type.definition.packageId,
                        type: type.definition.name,
                        name,
                    }),
                ),
            ),
        );
    }

    /** Collect the reserved permissions' keys, with each permission that only aliases one. */
    static #reservedPermissions(types: readonly Policy[]): Set<string> {
        return new Set(
            types.flatMap((type) => {
                // reserve a listed permission, then each alias, aliases of aliases as the set grows
                const { permissions } = type.definition;
                const reserved = new Set(type.definition.reserved ?? []);
                for (const name of reserved) {
                    for (const [alias, expression] of Object.entries(permissions)) {
                        if (expression.kind === "permission" && expression.name === name) {
                            reserved.add(alias);
                        }
                    }
                }

                return [...reserved].map((name) =>
                    PermissionReference.key({
                        packageId: type.definition.packageId,
                        type: type.definition.name,
                        name,
                    }),
                );
            }),
        );
    }

    /** Decide whether two policies declare one type: one key, both intrinsic or both declared. */
    static #isSameType(left: Policy, right: Policy): boolean {
        return (
            left === right ||
            (AccessSchema.#policyKey(left) === AccessSchema.#policyKey(right) &&
                INTRINSIC_POLICIES.includes(left) === INTRINSIC_POLICIES.includes(right))
        );
    }

    /** Key a policy by its package and its type name. */
    static #policyKey(policy: Policy): string {
        return ObjectTypeReference.key({
            packageId: policy.definition.packageId,
            type: policy.definition.name,
        });
    }
}
