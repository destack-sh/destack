import type { AccessSchema } from "./schema.ts";
import {
    type ReplicaRegistration,
    type ScopeLink,
    Scope,
    ObjectReference,
    Subject,
} from "@destack/sync";
import {
    type Condition,
    Predicate,
    type Row,
    type Select,
    type RecordImage,
    type SelectRecord,
    TABLE,
    Table,
    alias,
    sql,
} from "@destack/db";
import { ReadSet, type Snapshot } from "@destack/db/database";
import { schema } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { PRESENT, PermissionReference } from "../declare/permission.ts";
import type { SubjectType } from "../declare/subject.ts";
import { CONTAINED } from "../declare/expression.ts";
import { WILDCARD } from "../declare/grant.ts";
import { ACCESS_PACKAGE_ID, anyone } from "../declare/principal.ts";
import * as principal from "../declare/principal.ts";
import { AccessContext, Caller, Contact } from "../context/context.ts";
import { Elevation } from "../context/elevation.ts";
import { type GrantObject, type AccessPermission, GrantPermission } from "../grant/permission.ts";
import { Grant } from "../grant/grant.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship, type RoleBinding } from "../relationship/table.ts";
import { accessRole, accessRolePermission } from "../role/table.ts";
import { Role, RolePermission } from "../role/role.ts";
import { RoleGrant } from "../role/grant.ts";
import { Authority } from "./authority.ts";
import { TupleCondition, type ConditionContext } from "./condition.ts";
import type { Gate } from "./decision.ts";
import { Authorizer, type ResolveOptions } from "./authorizer.ts";
import type { AuthorizerCache } from "./cache.ts";
import { type FieldRelation, TableMapping } from "./mapping.ts";

/** No roles, for reading bound roles outside any chain. */
const NO_ROLES: RoleRows = { rows: [], permissions: [], relationships: [] };

/** The permission key that lists the owner roles, granting every unreserved permission. */
export const OWNING = "*";

/** The objects rows' field relations refer to, by referring object and relation. */
export type Related = ReadonlyMap<string, ReadonlyMap<string, ObjectReference>>;

/** A caller's access in one scope: authority, scope chain, roles along it and validity time. */
export class Access {
    /** The scope every protected row of a query belongs to. */
    readonly scope: string;
    /** The caller. */
    readonly context: AccessContext;
    /** What the caller's chain of grants gives it, absent for its whole authority. */
    readonly permissions: readonly AccessPermission[] | undefined;
    /** The represented subject's identities and subject sets. */
    readonly authority: Authority;
    /** The objects of the scope and every scope enclosing it, nearest first. */
    readonly scopes: readonly ObjectReference[];
    /** What each role along the scope chain grants, directly or through included roles. */
    readonly grants: ReadonlyMap<string, RoleGrant>;
    /** Whether the scope or an enclosing one is suspended, withholding most permissions. */
    readonly isSuspended: boolean;
    /** Whether the scope's or an enclosing scope's storage is capped, refusing all but deletes. */
    readonly isCapped: boolean;
    /** The fenced scope nearest in the chain and the machine it moves to. */
    readonly moved: { readonly scope: string; readonly machine: string } | undefined;
    /** The partition of the scope's objects, absent for a scope this database lacks. */
    readonly partition: string | undefined;
    /** The next moment time changes the caller's relationships, sets, roles or elevation. */
    readonly until: number | undefined;
    /** The last moment one of the caller's relationships expired, absent while none did. */
    readonly expiredAt: number | undefined;
    /**
     * The chain's roles by permission and the caller's bindings, as one sorted JSON list.
     *
     * A role is `[permission, role, binding?]`, and a binding is `[null, role, binding]`.
     */
    readonly roleKey: string;
    /** The role bindings of the caller's authority, in any scope. */
    readonly bindings: readonly RoleBinding[];
    /** The replicas including its scopes that its live check read, none for a skipped check. */
    readonly replicas: readonly ReplicaRegistration[];
    /** The chain's and the caller's roles granting each permission, by permission key. */
    readonly #roles: ReadonlyMap<string, readonly string[]>;
    /** The chain's and the caller's roles granting every unreserved permission, as owners' do. */
    readonly #owning: readonly string[];
    /** The roles bound outside the scope chain, each with the only bindings it grants through. */
    readonly #confined: ReadonlyMap<string, ReadonlySet<string>>;
    /** Whether the caller is a member of the scope, once asked. */
    #isMember: boolean | undefined;
    /** The permissions the scope's roles give only on approval, by key. */
    readonly #waiting: ReadonlySet<string>;
    /** Whether the decision assumes an approval, as a probe of what one would lift. */
    readonly isApproved: boolean;
    /** The authorizer whose reserved, elevated and suspended permissions apply. */
    readonly #authorizer: Authorizer;
    /** The scope and every scope enclosing it, nearest first. */
    readonly #links: readonly ScopeLink[];
    /** What the resolution read, which a later call at another time binds again. */
    readonly #resolved: ConstructorParameters<typeof Access>[1];

    /** Assemble a resolved caller from what its resolution read. */
    constructor(
        authorizer: Authorizer,
        resolved: {
            readonly scope: string;
            readonly context: AccessContext;
            readonly permissions: readonly AccessPermission[] | undefined;
            readonly authority: Authority;
            readonly links: readonly ScopeLink[];
            readonly grants: ReadonlyMap<string, RoleGrant>;
            readonly confined: ReadonlyMap<string, ReadonlySet<string>>;
            readonly isApproved: boolean;
            readonly bindings: readonly RoleBinding[];
            readonly replicas: readonly ReplicaRegistration[];
            readonly until: number | undefined;
            readonly expiredAt: number | undefined;
        },
    ) {
        // retain what the resolution read
        this.#authorizer = authorizer;
        this.#resolved = resolved;
        this.scope = resolved.scope;
        this.context = resolved.context;
        this.permissions = resolved.permissions;
        this.authority = resolved.authority;
        this.#links = resolved.links;
        this.scopes = resolved.links.map((link) => link.object);
        this.grants = resolved.grants;
        this.bindings = resolved.bindings;
        this.replicas = resolved.replicas;
        this.isSuspended = resolved.links.some((link) => link.isSuspended);
        this.isCapped = resolved.links.some((link) => link.isCapped);
        const fenced = Scope.fenced(resolved.links);
        this.moved =
            fenced?.movedTo === undefined
                ? undefined
                : { scope: fenced.object.id, machine: fenced.movedTo };
        this.partition = resolved.links[0]?.partition;
        this.until = resolved.until;
        this.expiredAt = resolved.expiredAt;

        // index the roles by the permissions they give, apart from the owner roles granting everything
        const roles = new Map<string, string[]>();
        const waiting = new Set<string>();
        const owning: string[] = [];
        for (const [role, grant] of resolved.grants) {
            // list an owner role apart
            if (grant.isOwner) {
                owning.push(role);
            }
            // index any other role under each permission it gives now
            else {
                for (const permission of grant.permissions) {
                    const key = RolePermission.reference(permission);
                    // grant at once, or on approval when the decision assumes one
                    if (permission.mode !== "approval" || resolved.isApproved) {
                        roles.set(key, [...(roles.get(key) ?? []), role]);
                    }
                    // wait for an approval otherwise
                    else {
                        waiting.add(key);
                    }
                }
            }
        }
        this.#roles = roles;
        this.#owning = owning;
        this.#confined = resolved.confined;
        this.#waiting = waiting;
        this.isApproved = resolved.isApproved;

        // list each role under its permission keys, a confined role once per binding it grants through
        const entries = (key: string, role: string) => {
            const confined = resolved.confined.get(role);

            return confined === undefined
                ? [[key, role]]
                : [...confined].map((binding) => [key, role, binding]);
        };
        const listed = [
            ...[...roles].flatMap(([key, granted]) =>
                granted.flatMap((role) => entries(key, role)),
            ),
            ...owning.flatMap((role) => entries(OWNING, role)),
            ...resolved.bindings.map(({ id, roleId }) => [null, roleId, id]),
        ];

        // sort them, as the database lists them in any order
        this.roleKey = `[${listed
            .map((entry) => JSON.stringify(entry))
            .toSorted()
            .join(",")}]`;
    }

    /** The identifiers of the objects that its roles, subjects and permissions refer to. */
    get objectIds(): readonly string[] {
        return [
            ...this.bindings.map(({ object }) => object.id),
            ...this.authority.subjects.map(({ id }) => id),
            ...(this.permissions ?? []).flatMap(({ objectId }) => objectId ?? []),
        ];
    }

    /** Resolve a caller's access in a scope as a snapshot shows it. */
    static async resolve(
        snapshot: Snapshot,
        scope: string,
        context: AccessContext,
        authorizer: Authorizer,
        options: ResolveOptions = {},
    ): Promise<Access> {
        // reject invalid request time before reading expiring records
        const { links: known, isApproved = false } = options;
        if (!Number.isFinite(context.now)) {
            throw AccessError.of("REQUEST_TIME_INVALID", "request time is invalid: must be finite");
        }

        // read the chain, unless the caller read it in the same snapshot already
        const links = known ?? (await Scope.chain(snapshot, scope));
        const chain = [scope, ...links.map((link) => link.object.id).filter((id) => id !== scope)];
        const scopes = links.map((link) => link.object);

        // refuse a credential bound to a scope neither in the chain nor a descendant, whose ancestors' replicas it holds
        const confined = context.credential?.scope;
        if (
            confined !== undefined &&
            !(await Access.#allowsScope(snapshot, scope, chain, confined))
        ) {
            throw AccessError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                `authentication required: the caller's credential only applies to '${confined}'`,
            );
        }

        // refuse a caller without its signed chain
        Caller.requireChain(context);

        // read the subject sets of the caller with their containing scopes, beside the chain's roles
        const [replicas, represented, chained, open, anyones] = await Promise.all([
            snapshot.position === undefined
                ? authorizer.requireLive(snapshot.database, chain, context.subject)
                : [],
            Access.#represented(snapshot, context, scopes, authorizer).then((sets) =>
                Access.expand(snapshot, sets, context, authorizer.schema, scopes),
            ),
            Access.#readRoleRows(snapshot, chain, "scope", authorizer.cache(snapshot.database)),
            Access.#openBindings(snapshot, chain, context, authorizer.schema),
            Access.#expiryOpen(snapshot, context),
        ]);

        // read the chain's grants, each within its space
        const entries = authorizer.schema.isGrantHome
            ? await Grant.narrow(snapshot, context, chain)
            : Grant.permissions(context);
        const permissions = entries === undefined ? undefined : authorizer.schema.resolve(entries);

        // add the roles bound to the caller anywhere, and to anyone on the chain
        const bindings = [...represented.bindings, ...open];
        const roles = await Access.#readRoles(snapshot, chained, bindings, context);

        // take the earliest time a subject set, inclusion, granted permission or elevation changes
        const next = earliest([
            roles.until,
            represented.until,
            anyones.until,
            ...(permissions ?? []).map((permission) => permission.until),
            ...[...authorizer.schema.elevated.values()].map((elevation) =>
                Elevation.until(elevation, context.credential?.assurance, context.now),
            ),
        ]);

        return new Access(authorizer, {
            scope,
            context,
            permissions,
            authority: new Authority(represented.subjects),
            links,
            grants: roles.grants,
            confined: roles.confined,
            isApproved,
            bindings,
            replicas,
            until: next,
            expiredAt: latest([represented.expiredAt, anyones.expiredAt]),
        });
    }

    /** Bind the resolved access to another call of the same caller, at its time. */
    at(context: AccessContext): Access {
        return new Access(this.#authorizer, { ...this.#resolved, context });
    }

    /** List the caller's represented subjects: itself, its contacts, and their scopes' sets. */
    static async #represented(
        snapshot: Snapshot,
        context: AccessContext,
        scopes: readonly ObjectReference[],
        authorizer: Authorizer,
    ): Promise<Subject[]> {
        const identified = [context.subject, ...context.groups];

        return [
            ...identified,
            ...context.contacts.map((contact) => Contact.subject(contact)),
            ...(context.placement ?? []),
            ...Access.#contained(identified, scopes, authorizer),
        ];
    }

    /** Resolve the caller in scopes this one encloses, in reads shared by all of them. */
    async descend(snapshot: Snapshot, scopes: readonly string[]): Promise<Map<string, Access>> {
        // link each scope up to this one, leaving out scopes outside this one or credential confinement
        const rows = await this.#readBetween(snapshot, scopes);
        const confined = this.context.credential?.scope;
        const ancestors =
            confined === undefined ? undefined : await Access.#ancestorsOf(snapshot, confined);
        const below = new Map<string, ScopeLink[]>();
        for (const scope of new Set(scopes)) {
            const links = this.#linksUp(rows, scope);
            if (links !== undefined) {
                const chain = [
                    scope,
                    ...links.map((link) => link.object.id),
                    ...this.#links.map((link) => link.object.id),
                ];
                if (
                    confined === undefined ||
                    chain.includes(confined) ||
                    ancestors?.has(scope) === true
                ) {
                    below.set(scope, links);
                }
            }
        }

        // refuse stale replicas of the scopes' access, and find the scopes defining roles
        const ids = [...new Set([...below.values()].flat().map((link) => link.object.id))];
        const [defining, replicas] = await Promise.all([
            snapshot.select(
                accessRole,
                ["scope"],
                ids.map((id) => [id]),
            ),
            snapshot.position === undefined
                ? this.#authorizer.requireLive(snapshot.database, ids, this.context.subject)
                : [],
        ]);
        const defined = new Set(defining.map((row) => row.scope));

        // resolve each scope below this one in parallel
        const entries = await Promise.all(
            [...below].map(
                async ([scope, links]) =>
                    [scope, await this.#below(snapshot, scope, links, defined, replicas)] as const,
            ),
        );

        return new Map(entries);
    }

    /** Report whether a credential confined to a scope may read a target scope. */
    static async #allowsScope(
        snapshot: Snapshot,
        scope: string,
        chain: readonly string[],
        confined: string,
    ): Promise<boolean> {
        return (
            chain.includes(confined) || (await Access.#ancestorsOf(snapshot, confined)).has(scope)
        );
    }

    /** Read the ancestor scope identifiers of one confined scope. */
    static async #ancestorsOf(snapshot: Snapshot, confined: string): Promise<ReadonlySet<string>> {
        const links = (await Scope.chains(snapshot, [confined])).get(confined) ?? [];

        return new Set(links.map((link) => link.object.id));
    }

    /** Read the rows of some scopes and of the scopes between them and this scope's chain. */
    async #readBetween(
        snapshot: Snapshot,
        scopes: readonly string[],
    ): Promise<Map<string, SelectRecord<typeof Scope.table>>> {
        // read up from the scopes until this scope's chain
        const chain = new Set(this.#links.map((link) => link.object.id));
        const rows = new Map<string, SelectRecord<typeof Scope.table>>();
        for (let wanted = scopes.filter((id) => !chain.has(id)); wanted.length > 0;) {
            // read the wanted rows and their parents
            const read = await snapshot.select(
                Scope.table,
                ["scope"],
                wanted.map((id) => [id]),
            );
            for (const row of read) {
                rows.set(row.scope, row);
            }
            wanted = [...new Set(read.map((row) => row.parent))].filter(
                (id) => !rows.has(id) && !chain.has(id),
            );
        }

        return rows;
    }

    /** Link a scope up to this one, absent for a scope this one does not enclose. */
    #linksUp(
        rows: ReadonlyMap<string, SelectRecord<typeof Scope.table>>,
        scope: string,
    ): ScopeLink[] | undefined {
        // walk the parents once each
        const links: ScopeLink[] = [];
        const visited = new Set<string>();
        for (
            let current = rows.get(scope);
            current !== undefined && !visited.has(current.scope);
            current = rows.get(current.parent)
        ) {
            // link the row, ending at this scope
            visited.add(current.scope);
            links.push(Scope.link(current));
            if (current.parent === this.scope) {
                return links;
            }
        }

        return undefined;
    }

    /** Resolve the caller in one enclosed scope, reusing these roles unless the chain adds more. */
    async #below(
        snapshot: Snapshot,
        scope: string,
        links: readonly ScopeLink[],
        defined: ReadonlySet<string>,
        replicas: readonly ReplicaRegistration[],
    ): Promise<Access> {
        // expand the authority again when the chain's scopes take sets from enclosing scopes
        const chain = [...links, ...this.#links];
        const isEnclosed = links.some((link) => this.#authorizer.schema.isEnclosed(link.object));
        const expanded = isEnclosed
            ? await Access.expand(
                  snapshot,
                  this.authority.subjects,
                  this.context,
                  this.#authorizer.schema,
                  chain.map((link) => link.object),
              )
            : undefined;
        const authority =
            expanded === undefined ? this.authority : new Authority(expanded.subjects);
        const open = await Access.#openBindings(
            snapshot,
            chain.map((link) => link.object.id),
            this.context,
            this.#authorizer.schema,
        );
        const own = expanded === undefined ? this.bindings : expanded.bindings;
        const bindings = [
            ...new Map([...own, ...open].map((binding) => [binding.id, binding])).values(),
        ];

        // read the roles of a chain that defines more, or of new bindings
        const isDefining =
            links.some((link) => defined.has(link.object.id)) ||
            bindings.some((binding) => !this.bindings.some((known) => known.id === binding.id));
        const roles = isDefining
            ? await Access.#readRoles(
                  snapshot,
                  await Access.#readRoleRows(
                      snapshot,
                      chain.map((link) => link.object.id),
                      "scope",
                      this.#authorizer.cache(snapshot.database),
                  ),
                  bindings,
                  this.context,
              )
            : { grants: this.grants, confined: this.#confined, until: undefined };

        return new Access(this.#authorizer, {
            scope,
            context: this.context,
            permissions: this.permissions,
            authority,
            links: chain,
            grants: roles.grants,
            confined: roles.confined,
            isApproved: this.isApproved,
            bindings,
            replicas: [...this.replicas, ...replicas],
            until: earliest([this.until, roles.until, expanded?.until]),
            expiredAt: latest([this.expiredAt, expanded?.expiredAt]),
        });
    }

    /** Read the roles bound to anyone on some scopes, as the request's conditions allow. */
    static async #openBindings(
        snapshot: Snapshot,
        scopes: readonly string[],
        context: ConditionContext,
        declared: Pick<AccessSchema, "accepts">,
    ): Promise<RoleBinding[]> {
        // read anyone's relationships on the scopes
        const { packageId, name } = anyone.definition;
        const rows = await snapshot.select(
            accessRelationship,
            ["subjectPackageId", "subjectType", "objectId"],
            scopes.map((scope) => [packageId, name, scope]),
        );

        // keep the roles that count for the request
        return rows
            .map((row) => Table.record(accessRelationship, row))
            .filter((row) => Relationship.isBinding(row))
            .filter(
                (row) =>
                    declared.accepts(row) && new TupleCondition(row).failure(context) === undefined,
            );
    }

    /** Read when a relationship to anyone next changes by time, and when one last expired. */
    static async #expiryOpen(
        snapshot: Snapshot,
        context: Pick<ConditionContext, "now">,
    ): Promise<{ readonly until: number | undefined; readonly expiredAt: number | undefined }> {
        // record the relationships read
        const { definition } = anyone;
        const given = alias(accessRelationship, "access_open");
        snapshot.reads?.images(accessRelationship, {
            subjectPackageId: definition.packageId,
            subjectType: definition.name,
        });

        // read the earliest start or end after now, and the latest end before it
        const [read] = await snapshot.query(
            async (source) => sql`SELECT ${TupleCondition.next(given, context)} AS "next",
                    ${TupleCondition.last(given, context)} AS "last"
                FROM ${source(accessRelationship)} AS ${given}
                WHERE ${given.subjectPackageId} = ${definition.packageId}
                    AND ${given.subjectType} = ${definition.name}`,
            schema.object({
                next: schema.number().nullable(),
                last: schema.number().nullable(),
            }),
        );

        return { until: read?.next ?? undefined, expiredAt: read?.last ?? undefined };
    }

    /** Add the subject sets of some subjects breadth first. */
    static async expand(
        snapshot: Snapshot,
        subjects: readonly Subject[],
        context: ConditionContext,
        authorizer: Pick<
            AccessSchema,
            "accepts" | "fields" | "memberships" | "implied" | "enclosed" | "sets" | "find"
        >,
        chain: readonly ObjectReference[],
        by: "all" | "relations" = "all",
    ): Promise<{
        readonly subjects: Subject[];
        readonly bindings: RoleBinding[];
        readonly until: number | undefined;
        readonly expiredAt: number | undefined;
    }> {
        // allow the identities and verified subject sets, and their sets on the chain
        const expanded = new Map<string, Subject>();
        const bindings = new Map<string, RoleBinding>();
        const moments: (number | undefined)[] = [];
        const expiries: (number | undefined)[] = [];
        let frontier = Access.#expand(subjects, expanded, authorizer, chain);
        while (frontier.length > 0) {
            // read the relationships and field sets of the frontier subjects together
            const level = frontier;
            const [held, ...fielded] = await Promise.all([
                Relationship.readBySubject(snapshot, level),
                ...authorizer.fields.map((entry) => Access.#fieldSets(snapshot, entry, level)),
            ]);

            // split the relationships that count, as the request's conditions allow, into memberships
            //  and bindings
            const current = held.filter(
                (row) =>
                    authorizer.accepts(row) &&
                    new TupleCondition(row).failure(context) === undefined,
            );
            const related = current.filter((row) =>
                Access.#isMembership(row, authorizer.memberships),
            );
            const bound = current.filter((relationship) => Relationship.isBinding(relationship));

            // select the role bindings of the frontier subjects
            for (const binding of bound) {
                bindings.set(binding.id, binding);
            }

            // read the bound roles, each confined to its bindings as checks confine it
            const roles =
                bound.length === 0 || by === "relations"
                    ? undefined
                    : await Access.#readRoles(snapshot, NO_ROLES, bound, context);
            const given = bound.flatMap((binding) => {
                const grant = roles?.grants.get(binding.roleId);
                const isConfined = roles?.confined.get(binding.roleId)?.has(binding.id) === true;

                return grant === undefined || !isConfined
                    ? []
                    : authorizer
                          .sets(grant, binding.object)
                          .map((relation) => ({ ...binding.object, relation }));
            });

            // note when each relationship of the frontier subjects next starts or stops applying
            moments.push(...held.map((row) => TupleCondition.until(row, context)), roles?.until);
            expiries.push(...held.map((row) => TupleCondition.expiredAt(row, context)));

            // continue from each relationship's set and the permission sets it decides
            const next = [
                ...related.flatMap((row) => {
                    // refuse a role binding among the memberships
                    if (row.relation === null) {
                        throw new TypeError(`membership '${row.id}' has no relation`);
                    }

                    const type = { packageId: row.object.packageId, type: row.object.type };

                    return [row.relation, ...authorizer.implied(type, row.relation)].map(
                        (relation) => ({ ...row.object, relation }),
                    );
                }),
                ...fielded.flat(),
                ...given,
            ];
            frontier = Access.#expand(next, expanded, authorizer, chain);
        }

        return {
            subjects: [...expanded.values()],
            bindings: [...bindings.values()],
            until: earliest(moments),
            expiredAt: latest(expiries),
        };
    }

    /** List the containment sets of the principals' scopes. */
    static #contained(
        subjects: readonly Subject[],
        chain: readonly ObjectReference[],
        authorizer: Pick<Authorizer, "schema">,
    ): Subject[] {
        const sets: Subject[] = [];
        for (const subject of subjects) {
            // skip subject sets and wildcards
            if (subject.relation !== undefined || Subject.isWildcard(subject)) {
                continue;
            }

            // find the principal's scopes below the universe, including the principal itself
            const isGlobal = subject.scope === Scope.universe.id;
            const place = chain.findIndex(
                (scope) => scope.id === subject.id || (!isGlobal && scope.id === subject.scope),
            );
            const enclosing = place === -1 ? [] : chain.slice(place);

            // contain a global scope's principal in itself, by its universe reference
            if (isGlobal && authorizer.schema.find(subject)?.definition.scope === true) {
                sets.push({ ...subject, relation: CONTAINED });
            }

            // list each enclosing scope's set
            for (const scope of enclosing.filter((each) => each.id !== Scope.universe.id)) {
                sets.push({ ...scope, relation: CONTAINED });
            }
        }

        return sets;
    }

    /** Add unseen subjects to an expansion with their sets on enclosed scopes, returning them. */
    static #expand(
        subjects: readonly Subject[],
        expanded: Map<string, Subject>,
        authorizer: Pick<AccessSchema, "enclosed" | "find">,
        chain: readonly ObjectReference[],
    ): Subject[] {
        // walk the subjects and their sets in order
        const added: Subject[] = [];
        const pending = [...subjects];
        for (const subject of pending) {
            // take each subject not seen before, in order
            const key = Subject.key(subject);
            if (expanded.has(key)) {
                continue;
            }
            expanded.set(key, subject);
            added.push(subject);

            // queue a global principal's set under its universe reference too, as relationships name it
            const isGlobal = authorizer.find(subject)?.definition.isGlobal === true;
            if (subject.relation !== undefined && isGlobal) {
                pending.push({ ...subject, scope: Scope.universe.id });
            }

            // queue its sets on the enclosed scopes of the chain
            const enclosed =
                subject.relation === undefined
                    ? []
                    : authorizer.enclosed(subject, subject.relation);
            for (const set of enclosed) {
                pending.push(
                    ...chain
                        .filter(
                            (scope) =>
                                scope.packageId === set.packageId &&
                                scope.type === set.type &&
                                scope.scope === subject.id,
                        )
                        .map((scope) => ({ ...scope, relation: set.name })),
                );
            }
        }

        return added;
    }

    /** Report whether a permission is reserved, so owner roles leave it out. */
    isReserved(permission: PermissionReference): boolean {
        return this.#authorizer.schema.reserved.has(PermissionReference.key(permission));
    }

    /** Decide whether a role binding grants its permission. */
    binds(role: {
        readonly id: string;
        readonly binding: string;
        readonly permission: PermissionReference | null;
    }): boolean {
        // find the role among the owner roles, or among those granting the permission
        const confined = this.#confined.get(role.id);
        const isGranting =
            role.permission === null
                ? this.#owning.includes(role.id)
                : this.#grants(role.permission, role.id);

        return isGranting && (confined === undefined || confined.has(role.binding));
    }

    /** List the roles giving a permission, or everything for null. */
    roles(permission: PermissionReference | null): readonly string[] {
        // take the owner roles alone for everything
        if (permission === null) {
            return this.#owning;
        }

        // add those with the permission
        const listed = this.#keys(permission).flatMap((key) => this.#roles.get(key) ?? []);

        return this.isReserved(permission) ? listed : [...listed, ...this.#owning];
    }

    /** List the keys roles give a permission under, with wildcards for an unreserved one. */
    #keys(permission: PermissionReference): readonly string[] {
        return this.#authorizer.schema.takesWildcards(permission)
            ? RolePermission.references(permission)
            : [PermissionReference.key(permission)];
    }

    /** Report whether a role grants a permission, or is an owner role with every unreserved one. */
    #grants(permission: PermissionReference, roleId: string): boolean {
        return this.roles(permission).includes(roleId);
    }

    /** Read the gate a request fails on a row before grants: credential, elevation, suspension. */
    gate(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        related: Related | undefined,
    ): Gate | undefined {
        const object = Access.object(this.scope, mapping, row);

        return this.allows(permission, object, related) ? this.blocked(permission) : "grant";
    }

    /** Read a row in a scope as a grant object. */
    static object(
        scope: string,
        mapping: TableMapping,
        row: Row,
    ): GrantObject & Pick<ObjectReference, "id"> {
        return {
            scope,
            id: TableMapping.text(row, mapping.id),
            matches: (where: Condition) => Access.matches(where, mapping, row),
        };
    }

    /** Decide a grant's condition on a row. */
    static matches(where: Condition, mapping: TableMapping, row: Row): boolean {
        // resolve the condition to the row's columns
        const predicate = mapping.policy.resolve({ kind: "resource", condition: where });
        const columns = Predicate.rename(predicate, (name) =>
            TableMapping.attribute(mapping, name),
        );
        const match = Predicate.compile(columns, mapping.table);

        return (
            match({
                field: (name) => row[name],
                placeholder: (name) => {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `condition is invalid: cannot read request attribute '${name}'`,
                    );
                },
                exists: (via) => {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        `condition is invalid: cannot follow relation '${via}'`,
                    );
                },
                search: () => {
                    throw AccessError.of(
                        "DECLARATION_BROKEN",
                        "condition is invalid: cannot search",
                    );
                },
            }) === true
        );
    }

    /** Decide whether the credential allows a permission on an object, directly or by a source. */
    allows(
        permission: PermissionReference,
        object: GrantObject & Pick<ObjectReference, "id">,
        related?: Related,
    ): boolean {
        // allow a permission the grant gives along its scopes
        if (this.isGranted(permission, object)) {
            return true;
        }

        // allow a derived permission when a source is allowed, on the same object or the related one in its scope
        return this.#authorizer.schema.sources(permission, object).some((source) => {
            const target =
                source.relation === undefined
                    ? undefined
                    : related?.get(object.id)?.get(source.relation);

            // allow a source on the same object
            if (source.relation === undefined) {
                return this.allows({ ...permission, name: source.permission }, object, related);
            }
            // allow a source on the related object, failing its conditions
            else if (target !== undefined) {
                const { packageId, type } = target;
                const unread = { ...target, matches: () => false };

                return this.allows({ packageId, type, name: source.permission }, unread, related);
            }
            // refuse a source on an object the row refers to none of
            else {
                return false;
            }
        });
    }

    /** Report whether the grant gives a permission on an object at once, along its scopes. */
    isGranted(permission: PermissionReference, object: GrantObject): boolean {
        return this.#isCovered(permission, object, (at) =>
            GrantPermission.allows(permission, at, this.permissions),
        );
    }

    /** Report whether the grant may give a permission anywhere, directly or by a source. */
    isGrantable(permission: PermissionReference): boolean {
        // allow an unlimited caller, or a grant entry giving the permission
        const isGiven = this.permissions?.some((entry) =>
            GrantPermission.implies(entry.permission, permission),
        );
        if (isGiven !== false) {
            return true;
        }

        // allow by a granted source, or by any relation source
        return this.#authorizer.schema
            .sources(permission)
            .some(
                (source) =>
                    source.relation !== undefined ||
                    this.isGrantable({ ...permission, name: source.permission }),
            );
    }

    /** Report whether the grant gives a permission on an object once approved, along its scopes. */
    isGrantedOnApproval(permission: PermissionReference, object: GrantObject): boolean {
        return this.#isCovered(permission, object, (at) =>
            GrantPermission.allowsOnApproval(permission, at, this.permissions),
        );
    }

    /** Report whether the grant gives anything in the scope or along the scopes it reaches. */
    grantsHere(): boolean {
        return (this.permissions ?? []).some((entry) => {
            // give an entry of every scope
            if (entry.scope === undefined) {
                return true;
            }
            // give the wildcard or PRESENT in one of the access's scopes
            else if (entry.permission === WILDCARD || entry.permission === PRESENT) {
                return this.scopes.some((scope) => scope.id === entry.scope);
            }
            // give a permission in a scope along its type's path
            else {
                return this.#authorizer.schema
                    .path(entry.permission)
                    .some((_, depth) => this.scopes[depth]?.id === entry.scope);
            }
        });
    }

    /** Report whether a scope a permission on an object resolves through passes a test. */
    #isCovered(
        permission: PermissionReference,
        object: GrantObject,
        passes: (at: GrantObject) => boolean,
    ): boolean {
        // take the scopes the type reads through under a grant, else the object's own
        const isWalked = this.permissions !== undefined && this.scopes[0]?.id === object.scope;
        const path = isWalked ? this.#authorizer.schema.path(permission) : [[]];

        return path.some((_, depth) => {
            const scope = depth === 0 ? object.scope : this.scopes[depth]?.id;

            return scope !== undefined && passes({ ...object, scope });
        });
    }

    /** Read the same access by its subject's own rights, without its grants. */
    subject(): Access {
        return new Access(this.#authorizer, { ...this.#resolved, permissions: undefined });
    }

    /** Resolve the same access by its relations, without its roles and grants. */
    async related(snapshot: Snapshot): Promise<Access> {
        // expand the caller's sets again, without those its roles give
        const declared = this.#authorizer.schema;
        const { context, scopes } = this;
        const own = await Access.#represented(snapshot, context, scopes, this.#authorizer);
        const expanded = await Access.expand(snapshot, own, context, declared, scopes, "relations");

        return new Access(this.#authorizer, {
            ...this.#resolved,
            permissions: undefined,
            authority: new Authority(expanded.subjects),
            grants: new Map(),
            confined: new Map(),
            bindings: [],
        });
    }

    /** Read the same access with its scope chain active, as a resume would leave it. */
    active(): Access {
        return new Access(this.#authorizer, {
            scope: this.scope,
            context: this.context,
            permissions: this.permissions,
            authority: this.authority,
            links: this.#links.map((link) => ({ ...link, isSuspended: false })),
            grants: this.grants,
            confined: this.#confined,
            isApproved: this.isApproved,
            bindings: this.bindings,
            replicas: this.replicas,
            until: this.until,
            expiredAt: this.expiredAt,
        });
    }

    /** Read the gate a request fails on any object: its elevation or the scope's suspension. */
    blocked(permission: PermissionReference): Gate | undefined {
        const key = PermissionReference.key(permission);

        // require the authentication an elevated permission asks for
        if (!this.elevates(permission)) {
            return "elevation";
        }
        // require an active scope for all but the permissions kept while suspended
        else if (this.isSuspended && !this.#authorizer.schema.suspended.has(key)) {
            return "suspended";
        }

        return undefined;
    }

    /** Report whether the scope's roles give a permission only on approval. */
    isWaiting(permission: PermissionReference): boolean {
        return this.#keys(permission).some((key) => this.#waiting.has(key));
    }

    /** Report whether the caller has a permission on every object in the scope. */
    hasEverywhere(permission: PermissionReference): boolean {
        // require a grant that gives it on an object it knows nothing of
        const unknown = { scope: this.scope, id: "", matches: () => false };
        if (this.permissions !== undefined && !this.allows(permission, unknown)) {
            return false;
        }

        // check the gates, then the chain, whose roles leave out what is private
        const mapping = this.#authorizer.schema.mapping(permission);
        const hasPrivateRows =
            mapping !== undefined && this.#authorizer.schema.hasPrivateRows(mapping);

        return (
            this.blocked(permission) === undefined &&
            (hasPrivateRows ? this.owns(permission) : this.has(permission))
        );
    }

    /** Report whether the caller has a permission on the chain, by a role or as an owner. */
    has(permission: PermissionReference): boolean {
        return this.owns(permission) || this.#chained(permission);
    }

    /** List the scopes of the chain whose rows a role permits, and those the caller owns. */
    covered(permission: PermissionReference): {
        readonly permitted: readonly string[];
        readonly owned: readonly string[];
    } {
        // count a role for the rows of its scope and of the scopes inside it
        const above = this.scopes.map((_, depth) => this.scopes.slice(depth));
        const owned = above.filter((scopes) => this.owns(permission, scopes));
        const permitted = above.filter(
            (scopes) => this.owns(permission, scopes) || this.#chained(permission, scopes),
        );

        return { permitted: Access.#nearest(permitted), owned: Access.#nearest(owned) };
    }

    /** List the nearest scope of each chain. */
    static #nearest(chains: readonly (readonly ObjectReference[])[]): readonly string[] {
        return chains.flatMap(([scope]) => (scope === undefined ? [] : [scope.id]));
    }

    /** Report whether the caller owns some scopes, by an owner role or relation. */
    owns(permission: PermissionReference, scopes = this.scopes): boolean {
        // check owner role bindings, which give every unreserved permission
        const isOwning = !this.isReserved(permission) && this.#chained(null, scopes);

        // else check the scopes' owners
        return (
            isOwning ||
            scopes.some((scope) => {
                const owner = this.#authorizer.schema.owner(scope, permission);

                return owner !== undefined && this.authority.matches(owner);
            })
        );
    }

    /** Report whether a binding on one of some scopes gives a permission, or owns it for null. */
    #chained(permission: PermissionReference | null, scopes = this.scopes): boolean {
        return this.bindings.some(
            (binding) =>
                Access.#isOn(binding, scopes) &&
                this.binds({ id: binding.roleId, binding: binding.id, permission }),
        );
    }

    /** Report whether the caller's grant gives a role permission on everything in an object. */
    grantsAll(permission: RolePermission, object: ObjectReference): boolean {
        // give it in one of the scopes, or everything on the scope itself
        const { packageId, type, name } = permission;
        const wanted = packageId === null || type === null ? WILDCARD : { packageId, type, name };

        return (
            this.permissions === undefined ||
            this.permissions.some(
                (entry) =>
                    !GrantPermission.isOnApproval(entry) &&
                    entry.method === undefined &&
                    entry.where === undefined &&
                    (entry.objectId === undefined
                        ? GrantPermission.implies(entry.permission, wanted) &&
                          this.scopes.some(({ id }) => GrantPermission.spans(entry.scope, id))
                        : entry.permission === WILDCARD &&
                          entry.objectId === this.scopes[0]?.id &&
                          entry.objectId === object.id &&
                          GrantPermission.spans(entry.scope, object.scope)),
            )
        );
    }

    /** Report whether the caller's roles give a role permission or a wider one, on an object. */
    includes(permission: RolePermission, object: ObjectReference): boolean {
        // allow the owners of the scopes
        const isOwner =
            this.#chained(null) ||
            this.scopes.some((scope) => {
                const owner = this.#authorizer.schema.owner(scope, null);

                return owner !== undefined && this.authority.matches(owner);
            });

        // else find a role on the object or its scopes that gives it or a wildcard of it
        const roles = new Set(
            RolePermission.references(permission).flatMap((key) => this.#roles.get(key) ?? []),
        );

        return (
            isOwner ||
            this.bindings.some(
                (binding) =>
                    roles.has(binding.roleId) &&
                    Access.#isOn(binding, [object, ...this.scopes]) &&
                    (this.#confined.get(binding.roleId)?.has(binding.id) ?? true),
            )
        );
    }

    /** Report whether the caller is a member of the scope: inside it, its owner, or by a role. */
    isMember(): boolean {
        // decide it once, as every row of the scope asks
        if (this.#isMember !== undefined) {
            return this.#isMember;
        }

        // take a principal inside the scope, its owners, and whoever has a role on the scope or on
        //  one above it below the root, but not the public, which anyone stands for
        const [scope] = this.scopes;
        const scopes = this.scopes.filter(
            (each, position) => position === 0 || each.scope !== each.id,
        );
        this.#isMember =
            scope !== undefined &&
            (this.authority.matches({ ...scope, relation: CONTAINED }) ||
                this.owns({ packageId: scope.packageId, type: scope.type, name: "read" }) ||
                this.bindings.some(
                    (binding) => !anyone.is(binding.subject) && Access.#isOn(binding, scopes),
                ));

        return this.#isMember;
    }

    /** Report whether a binding is on one of some scopes. */
    static #isOn(binding: RoleBinding, scopes: readonly ObjectReference[]): boolean {
        return scopes.some(
            (scope) =>
                scope.id === binding.object.id &&
                scope.type === binding.object.type &&
                scope.packageId === binding.object.packageId,
        );
    }

    /** Report whether the caller meets a permission's elevation. */
    elevates(permission: PermissionReference): boolean {
        const elevation = this.#authorizer.schema.elevated.get(PermissionReference.key(permission));

        return (
            elevation === undefined ||
            [
                AccessContext.assurance(this.context),
                ...(this.permissions ?? [])
                    .filter(
                        (entry) =>
                            (entry.scope === undefined ||
                                this.scopes.some((scope) => scope.id === entry.scope)) &&
                            GrantPermission.implies(entry.permission, permission),
                    )
                    .map((entry) => entry.assurance),
            ].some((assurance) => Elevation.meets(elevation, assurance, this.context.now))
        );
    }

    /** The state of the scope chain: its scopes, suspension, cap, fence and partition, as a key. */
    get chainKey(): string {
        return JSON.stringify([
            this.scopes.map((scope) => scope.id),
            this.isSuspended,
            this.isCapped,
            this.moved ?? null,
            this.partition ?? null,
        ]);
    }

    /** Read roles by scope or identifier, with their permissions and relationships. */
    static async #readRoleRows(
        snapshot: Snapshot,
        keys: readonly string[],
        column: "scope" | "id",
        cache?: AuthorizerCache,
    ): Promise<RoleRows> {
        // read none for no keys
        if (keys.length === 0) {
            return { rows: [], permissions: [], relationships: [] };
        }
        // read the roles of scopes, reusing cached scope roles while their tables stay current
        else if (column === "scope") {
            const { commits } = snapshot.database.state;
            const roleCache = cache !== undefined && commits.isComplete ? cache : undefined;
            const byScope = new Map<string, RoleRows>();
            const missing: string[] = [];
            for (const scope of keys) {
                const cached =
                    roleCache === undefined ? undefined : await roleCache.getRoles(scope, snapshot);
                if (cached !== undefined) {
                    byScope.set(scope, cached);
                } else {
                    missing.push(scope);
                }
            }
            if (missing.length > 0) {
                // read the missing scopes together, recording their reads when caching
                const tables = roleCache === undefined ? undefined : new Set<string>();
                const reads = roleCache === undefined ? undefined : new ReadSet();
                const generation = commits.generation;
                const target =
                    tables !== undefined && reads !== undefined
                        ? snapshot.tracking(tables).recording(reads)
                        : snapshot;
                const scopes = missing.map((scope) => [scope]);
                const [loadedRows, loadedPermissions, loadedRelationships] = await Promise.all([
                    target.select(accessRole, ["scope"], scopes),
                    target.select(accessRolePermission, ["scope"], scopes),
                    Relationship.readByObjectType(
                        target,
                        { packageId: ACCESS_PACKAGE_ID, type: principal.role.name },
                        missing,
                    ),
                ]);
                if (reads !== undefined) {
                    snapshot.reads?.add(reads);
                }
                const read =
                    tables !== undefined && reads !== undefined
                        ? [
                              ...new Set([
                                  ...tables,
                                  ...reads.tables.map((table) => table[TABLE].sqlName),
                              ]),
                          ]
                        : undefined;
                const isPositioned = snapshot.position !== undefined;
                const isCacheable =
                    roleCache !== undefined &&
                    read !== undefined &&
                    reads !== undefined &&
                    (isPositioned || generation === commits.generation) &&
                    read.every((table) => commits.isVersioned(table)) &&
                    (isPositioned || (await snapshot.touched(reads)) === undefined);
                for (const scope of missing) {
                    const scoped = {
                        rows: loadedRows.filter((row) => row.scope === scope),
                        permissions: loadedPermissions.filter((row) => row.scope === scope),
                        relationships: loadedRelationships.filter(
                            (row) => row.object.scope === scope,
                        ),
                    };
                    byScope.set(scope, scoped);
                    if (
                        isCacheable &&
                        roleCache !== undefined &&
                        read !== undefined &&
                        reads !== undefined
                    ) {
                        await roleCache.putRoles(scope, scoped, read, reads, snapshot);
                    }
                }
            }

            // assemble the scopes' rows in the caller's chain order
            const rows: Select<typeof accessRole>[] = [];
            const permissions: Select<typeof accessRolePermission>[] = [];
            const relationships: RecordImage<typeof accessRelationship>[] = [];
            for (const scope of keys) {
                const scoped = byScope.get(scope);
                if (scoped !== undefined) {
                    rows.push(...scoped.rows);
                    permissions.push(...scoped.permissions);
                    relationships.push(...scoped.relationships);
                }
            }

            return { rows, permissions, relationships };
        }

        // read the roles by identifier, then their permissions and the relationships on them together
        const rows = await snapshot.select(
            accessRole,
            ["id"],
            keys.map((id) => [id]),
        );
        const [permissions, relationships] = await Promise.all([
            snapshot.select(
                accessRolePermission,
                ["roleId"],
                rows.map((row) => [row.id]),
            ),
            Relationship.readByObject(
                snapshot,
                rows.map((row) => principal.role.reference(row.scope, row.id)),
            ),
        ]);

        return { rows, permissions, relationships };
    }

    /** Add the caller's bound roles outside the chain, closed over their inclusions. */
    static async #readRoles(
        snapshot: Snapshot,
        chained: RoleRows,
        bindings: readonly RoleBinding[],
        context: ConditionContext,
    ): Promise<{
        readonly grants: Map<string, RoleGrant>;
        readonly confined: ReadonlyMap<string, ReadonlySet<string>>;
        readonly until: number | undefined;
    }> {
        // read the bound roles outside the chain, and the chains of those bindings' scopes
        const chainedIds = new Set(chained.rows.map((row) => row.id));
        const outside = [...new Set(bindings.map((binding) => binding.roleId))].filter(
            (id) => !chainedIds.has(id),
        );
        const [held, bound] = await Promise.all([
            Access.#readRoleRows(snapshot, outside, "id"),
            outside.length === 0
                ? new Map<string, ScopeLink[]>()
                : Scope.chains(snapshot, [
                      ...new Set(bindings.map((binding) => binding.object.scope)),
                  ]),
        ]);

        // confine a bound role outside the chain to bindings at or below its scope
        const confined = new Map<string, ReadonlySet<string>>();
        for (const role of held.rows) {
            const allowed = bindings.filter(
                (binding) =>
                    binding.roleId === role.id &&
                    (role.scope === binding.object.id ||
                        role.scope === binding.object.scope ||
                        bound
                            .get(binding.object.scope)
                            ?.some((link) => link.object.id === role.scope) === true),
            );
            if (allowed.length > 0) {
                confined.set(role.id, new Set(allowed.map((binding) => binding.id)));
            }
        }

        // select the chain's roles and the confined bound roles, with their permissions and relationships
        const rows = [...chained.rows, ...held.rows.filter((role) => confined.has(role.id))];
        const selected = new Set<string>(rows.map((row) => row.id));
        const selectedPermissions = [...chained.permissions, ...held.permissions].filter((row) =>
            selected.has(row.roleId),
        );
        const relationships = [...chained.relationships, ...held.relationships];

        // select the current inclusions among those roles
        const byRole = Map.groupBy(selectedPermissions, (row) => row.roleId);
        const includes = relationships.filter(
            (row) =>
                row.relation === "includes" &&
                row.subject.packageId === ACCESS_PACKAGE_ID &&
                row.subject.type === principal.role.name &&
                row.subject.relation === undefined &&
                selected.has(row.object.id) &&
                new TupleCondition(row).failure(context) === undefined,
        );

        // close the roles over their inclusions
        const roles = rows.map((row) => ({
            id: row.id,
            permissions: (byRole.get(row.id) ?? []).map((granted) => Role.permission(granted)),
        }));

        return {
            confined,
            grants: RoleGrant.of(
                roles,
                includes.map((include) => ({
                    role: include.object.id,
                    included: include.subject.id,
                })),
            ),
            until: earliest(includes.map((include) => TupleCondition.until(include, context))),
        };
    }

    /** Decide whether a relationship makes its subject a member of a set of some or all types. */
    static #isMembership(
        row: RecordImage<typeof accessRelationship>,
        sets: readonly SubjectType[] | undefined,
    ): boolean {
        return (
            row.relation !== null &&
            (sets === undefined ||
                sets.some(
                    (set) =>
                        set.packageId === row.object.packageId &&
                        set.type === row.object.type &&
                        set.relation === row.relation,
                ))
        );
    }

    /** Read the sets a field makes some subjects members of. */
    static async #fieldSets(
        snapshot: Snapshot,
        entry: FieldRelation,
        subjects: readonly Subject[],
    ): Promise<Subject[]> {
        // read the rows with the subjects the field may have
        const holders = subjects.filter((subject) => Access.#isAcceptedBy(entry, subject));
        if (holders.length === 0) {
            return [];
        }
        const { mapping, field } = entry;
        const rows = await snapshot.select(
            mapping.table,
            [field.column],
            [...new Set(holders.map((subject) => subject.id))].map((id) => [id]),
        );

        // select the rows with a subject of their scope, or of any scope the field lists
        const definition = mapping.policy.definition;
        const keys = new Set(holders.map((holder) => Subject.key(holder)));

        return rows.flatMap((row) => {
            const scope = TableMapping.scope(mapping, row);
            const subject = {
                ...entry.subject,
                scope: field.scope ?? scope,
                id: TableMapping.text(row, field.column),
            };

            return keys.has(Subject.key(subject))
                ? [
                      {
                          packageId: definition.packageId,
                          type: definition.name,
                          scope,
                          id: TableMapping.text(row, mapping.id),
                          relation: entry.relation,
                      },
                  ]
                : [];
        });
    }

    /** Decide whether a field accepts a subject: one of its subject type, in its scope. */
    static #isAcceptedBy(entry: FieldRelation, subject: Subject): boolean {
        return (
            subject.packageId === entry.subject.packageId &&
            subject.type === entry.subject.type &&
            subject.relation === entry.subject.relation &&
            (entry.field.scope === undefined || entry.field.scope === subject.scope)
        );
    }
}

/** Take the earliest of some moments, absent when none is present. */
export function earliest(moments: readonly (number | undefined)[]): number | undefined {
    const present = moments.filter((moment): moment is number => moment !== undefined);

    return present.length === 0 ? undefined : Math.min(...present);
}

/** Read the latest of some moments, absent when none is present. */
function latest(moments: readonly (number | undefined)[]): number | undefined {
    const present = moments.filter((moment): moment is number => moment !== undefined);

    return present.length === 0 ? undefined : Math.max(...present);
}

/** Some roles' rows with their permissions and the relationships on them. */
type RoleRows = {
    /** The roles. */
    readonly rows: readonly Select<typeof accessRole>[];
    /** The permissions the roles grant. */
    readonly permissions: readonly Select<typeof accessRolePermission>[];
    /** The relationships on the roles, such as their inclusions. */
    readonly relationships: readonly RecordImage<typeof accessRelationship>[];
};
