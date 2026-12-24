import {
    replica,
    replicaKey,
    replicaScope,
    replicaSubscription,
    type ReplicaRegistration,
    ReplicaSet,
    Scope,
    type ScopeLink,
    ObjectReference,
    ObjectTypeReference,
    Subject,
} from "@destack/sync";
import type { Authority } from "./authority.ts";
import { type SQL, Table, TABLE, type Row, type RecordImage } from "@destack/db";
import {
    type DatabaseConnection,
    type Transaction,
    Snapshot,
    type Visibility,
    ReadSet,
} from "@destack/db/database";
import { PackageId } from "@destack/package";
import {
    canonicalize,
    Identifier,
    present,
    type UuidEnvironment,
    schema,
    zip,
} from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { Manager } from "../manager/manager.ts";
import type { Policy } from "../declare/policy.ts";
import { PermissionReference, type RefusedTarget } from "../declare/permission.ts";
import { type AccessExpression } from "../declare/expression.ts";
import { accepts } from "../declare/subject.ts";
import { ACCESS_PACKAGE_ID, anyone } from "../declare/principal.ts";
import { AccessContext, Caller, Credential } from "../context/context.ts";
import { HIGHEST_ASSURANCE, type StepUp } from "../context/elevation.ts";
import { accessRelationship } from "../relationship/table.ts";
import { Relationship } from "../relationship/relationship.ts";
import type { LinkSecret } from "../relationship/link.ts";
import type { Creation } from "./authorization.ts";
import { accessRole, OWNER_ROLE, SHARE_ROLES } from "../role/table.ts";
import { earliest, Access, type Related } from "./access.ts";
import { TupleCondition } from "./condition.ts";
import type { Decision, Explanation } from "./decision.ts";
import { Reader, Tree, type Tuple } from "./tuple.ts";
import { Lookup } from "./lookup.ts";
import { AuthorizerCache, type CacheMiss, type CacheSkip } from "./cache.ts";
import { TableMapping } from "./mapping.ts";
import { type Environment, SpanPath } from "@destack/environment";
import { type Context, TelemetryScope } from "@destack/telemetry";
import type { RowAccess, Source } from "./schema.ts";
import { ScopeChain } from "./chain.ts";
import { CHAIN_PUBLICATION } from "../replica/replica.ts";
import { AccessSchema, LAG_BEATS } from "./schema.ts";

/** The SQL names of the tables that list the replicas of a chain. */
const REPLICA_TABLES = [replica, replicaScope, replicaSubscription, replicaKey].map(
    (table) => table[TABLE].sqlName,
);

/** The span total counting resolutions the cache answered. */
const CACHE_HITS = "destack.access.cache.hits";

/** The span count of resolutions the cache did not answer, by why: `2 absent, 1 version x`. */
const CACHE_MISSES = "destack.access.cache.misses";

/** The span count of resolutions the cache did not keep, by why: `2 generation, 1 touched`. */
const CACHE_SKIPS = "destack.access.cache.skips";

/** How an access resolves beyond its scope and caller. */
export interface ResolveOptions {
    /** The scope's chain, when the caller read it in the same snapshot already. */
    readonly links?: readonly ScopeLink[];
    /** Whether the decision assumes an approval, as a probe of what one would lift. */
    readonly isApproved?: boolean;
    /**
     * Read the scopes the caller sits inside, as reads of the resolution.
     *
     * Every call of an authorizer passes the same reader, as the cache keys only its presence.
     */
    readonly within?: (snapshot: Snapshot) => Promise<readonly Subject[]>;
}

/** Decide policies over their objects' tables, in SQL or in memory from grants. */
export class Authorizer {
    /** The policies, their mappings and the state compiled from them, read-only once built. */
    readonly schema: AccessSchema;
    /** The scope chains of this database: where scopes live and what replicates them. */
    readonly chain: ScopeChain;
    /** The principal serving the database, absent for a database without one. */
    readonly server: Subject | undefined;

    /** Compile the policies, their referenced policies and their tables in this database. */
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
            /** The principal serving the database, such as the machine serving a space. */
            readonly server?: Subject;
        } = {},
    ) {
        // compile the schema, then the chains over it
        this.schema = new AccessSchema(policies, mappings, options);
        this.chain = new ScopeChain(this.schema);
        this.server = options.server;
    }

    /** Read a chain's access replicas, refusing the chain if one is stale. */
    async requireLive(
        database: DatabaseConnection,
        chain: readonly string[],
        subject: Subject,
    ): Promise<readonly ReplicaRegistration[]> {
        // pass the server at once, reading none
        if (this.#isServer(subject)) {
            return [];
        }

        // read the chain's access replicas, then require them live
        const replicas = await this.#replicas(database, chain);
        this.#requireLive(database, replicas, subject);

        return replicas;
    }

    /** Wait up to a lag for a chain's access replicas to go live, then refuse a stale one. */
    async waitLive(
        database: DatabaseConnection,
        chain: readonly string[],
        subject: Subject,
        // TODO #Robustness: require a signal, so every wait can be stopped
        signal?: AbortSignal,
    ): Promise<void> {
        // pass the server and a live chain at once
        const { lag } = this.schema;
        const set = new ReplicaSet(database);
        const replicas = this.#isServer(subject) ? [] : await this.#replicas(database, chain);
        if (replicas.every((each) => set.isLive(each.name, each.scope, lag))) {
            return;
        }

        // wait a lag for a stale replica's next page, until stopped, then refuse it
        const timeout = database.state.clock.timeout(lag);
        const deadline = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
        const stale = await this.scope(database).span(
            "destack.access.replica.wait",
            { "destack.access.scopes": [...chain] },
            () => set.waitLive(CHAIN_PUBLICATION, chain, lag, deadline),
        );
        signal?.throwIfAborted();
        if (stale !== undefined) {
            throw Authorizer.#stale(stale, lag);
        }
    }

    /** Read the access replicas of a chain. */
    async #replicas(
        database: DatabaseConnection,
        chain: readonly string[],
    ): Promise<readonly ReplicaRegistration[]> {
        const including = await new ReplicaSet(database).including(chain);

        return including.filter((each) => each.subscription?.publication === CHAIN_PUBLICATION);
    }

    /** Refuse a stale replica of a chain to every subject except the server. */
    #requireLive(
        database: DatabaseConnection,
        replicas: readonly ReplicaRegistration[],
        subject: Subject,
    ): void {
        // find the first stale replica
        const { lag } = this.schema;
        const set = new ReplicaSet(database);
        const stale = replicas.find((each) => !set.isLive(each.name, each.scope, lag));
        if (!this.#isServer(subject) && stale !== undefined) {
            throw Authorizer.#stale(stale, lag);
        }
    }

    /** Create the error for a stale replica, asking again at the next heartbeat page. */
    static #stale(stale: ReplicaRegistration, lag: number): Error {
        return AccessError.of(
            "REPLICA_UNAVAILABLE",
            `access replica '${stale.name}' of '${stale.scope}' is unavailable: its last page is older than ${lag} ms`,
            { retryAfter: lag / LAG_BEATS },
        );
    }

    /** Report whether a subject is the server, whose calls skip the live check. */
    #isServer(subject: Subject): boolean {
        return this.server !== undefined && Subject.same(this.server, subject);
    }

    /** The canonical form of each caller list a key wrote, by list. */
    readonly #lists = new WeakMap<readonly unknown[], string>();

    /** The canonical form of each caller context a key wrote, excluding time. */
    readonly #contexts = new WeakMap<AccessContext, string>();

    /** The canonical form of each caller attributes map a key wrote. */
    readonly #attributes = new WeakMap<AccessContext["attributes"], string>();

    /** The cache of each database connection's resolved accesses and bindings. */
    readonly #caches = new WeakMap<DatabaseConnection["state"], AuthorizerCache>();

    /** The telemetry scope of each environment the authorizer decides in, by its telemetry. */
    readonly #scopes = new WeakMap<Environment["telemetry"], TelemetryScope>();

    /** Refuse a relationship another database stores, returning the scope it lives in. */
    async requireRelationship(
        transaction: Transaction,
        request: { readonly object: ObjectReference } & ({ relation: string } | { role: string }),
    ): Promise<string> {
        // store a binding inside its scope at the scope's home, and any other beside its object
        const scope = await Relationship.scope(transaction.view(), request);
        if (scope === request.object.id) {
            await this.chain.requireHome(transaction, request.object, request.object.id);
        } else {
            await this.chain.requireLocal(transaction, request.object);
        }

        return scope;
    }

    /** Read a page of an object's relationships and role bindings in a snapshot, by identifier. */
    async relationships(
        snapshot: Snapshot,
        object: ObjectReference,
        access: Access,
        page: { readonly after?: string; readonly limit: number },
    ): Promise<Relationship[]> {
        // allow the relationships the caller may read, as relationship reads decide them
        const read = this.schema
            .policy({ packageId: ACCESS_PACKAGE_ID, type: "relationship" })
            .permission("read");
        const where = accessRelationship[TABLE].condition({ object });
        const rows = await snapshot.ordered(accessRelationship, {
            visible: await this.visibility(snapshot, read, access),
            where,
            orderBy: { id: "asc" },
            ...(page.after === undefined
                ? {}
                : { after: { id: schema.identifier("relationship").parse(page.after) } }),
            limit: page.limit,
        });

        return rows.map((row) => Relationship.decode(Table.record(accessRelationship, row)));
    }

    /** Encode a new object's first relationships as the rows its creation writes. */
    initialRelationships(
        object: ObjectReference,
        creation: Creation,
        now: number,
        environment: UuidEnvironment,
    ): RecordImage<typeof accessRelationship>[] {
        return (creation.relationships ?? []).flatMap((request) => {
            // leave role bindings to their scope's placement
            if ("role" in request) {
                return [];
            }

            // validate each relation before encoding it
            this.validate({ object, ...request }, now);
            const relationship = {
                id: Identifier.create("relationship", environment),
                object,
                relation: request.relation,
                subject: request.subject,
                createdAt: now,
                expiresAt: null,
            };

            return [
                {
                    ...Relationship.encode(relationship),
                    createdBy: null,
                    revision: 1,
                    ...Manager.values(null),
                },
            ];
        });
    }

    /** Require a relationship with an accepted subject and a future expiry. */
    validate(
        request: {
            readonly object: ObjectReference;
            readonly subject?: Subject;
            readonly expiresAt?: number | null;
            readonly link?: LinkSecret;
        } & ({ readonly relation: string } | { readonly role: string }),
        now: number,
    ): void {
        // read the subject, the expiry and whether the relationship binds a role
        const subject = request.subject;
        const expiresAt = request.expiresAt ?? null;
        const isRole = "role" in request;

        // refuse a relation the object's type does not declare
        const policy = this.schema.policy(request.object);
        if (
            "relation" in request &&
            !Object.hasOwn(policy.definition.relations, request.relation)
        ) {
            throw AccessError.of(
                "RELATIONSHIP_INVALID",
                `relationship is invalid: '${policy.name}' has no relation '${request.relation}'`,
            );
        }
        // require a subject the relation accepts
        else if (
            "relation" in request &&
            subject !== undefined &&
            !accepts(this.schema.relation(policy, request.relation), subject)
        ) {
            throw AccessError.of(
                "SUBJECT_INVALID",
                `subject is invalid: wrong type for relation '${request.relation}'`,
            );
        }
        // refuse a wildcard as a role's subject, but a share role below owner on a public type
        else if (
            isRole &&
            subject !== undefined &&
            Subject.isWildcard(subject) &&
            !(
                policy.definition.roles?.isPublic === true &&
                SHARE_ROLES.some((role) => role.id === request.role)
            )
        ) {
            throw AccessError.of(
                "WILDCARD_ROLE_INVALID",
                "role binding is invalid: only a share role on a public type binds to a wildcard",
            );
        }
        // refuse a link for a named subject
        else if (
            request.link !== undefined &&
            (subject === undefined || !Subject.isWildcard(subject))
        ) {
            throw AccessError.of(
                "RELATIONSHIP_INVALID",
                "relationship is invalid: a link shares with anyone",
            );
        }
        // require a role's subject set to be one that caller resolution expands
        else if (
            isRole &&
            subject?.relation !== undefined &&
            !this.schema.memberships.some(
                (set) =>
                    set.packageId === subject.packageId &&
                    set.type === subject.type &&
                    set.relation === subject.relation,
            )
        ) {
            throw AccessError.of(
                "ROLE_SUBJECT_DENIED",
                `subject '${subject.type}#${subject.relation}' is forbidden: roles bind to subject sets and scope relations`,
            );
        }
        // refuse an expiry on a relationship that must stay, and require a future one elsewhere
        else if (expiresAt !== null && this.isRequired(request)) {
            throw AccessError.of(
                "RELATIONSHIP_EXPIRY_INVALID",
                "relationship expiry is invalid: a required relationship cannot expire",
            );
        } else if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) {
            throw AccessError.of(
                "RELATIONSHIP_EXPIRY_INVALID",
                "relationship expiry is invalid: must be in the future",
            );
        }
    }

    /** Report whether an object must keep one such relationship: an owner or required relation. */
    isRequired(
        request: { readonly object: ObjectReference } & ({ relation: string } | { role: string }),
    ): boolean {
        return "role" in request
            ? request.role === OWNER_ROLE.id
            : this.schema.relation(this.schema.policy(request.object), request.relation)
                  .isRequired === true;
    }

    /** Resolve a principal in a scope at the strongest current authentication. */
    resolveAssured(
        snapshot: Snapshot,
        scope: string,
        subject: Subject,
        now: number,
        known?: readonly ScopeLink[],
    ): Promise<Access> {
        const context = AccessContext.of(Caller.of(subject), now);

        return this.resolve(snapshot, scope, context, known === undefined ? {} : { links: known });
    }

    /** Decide whether a subject has a permission on one object now. */
    async permits(
        snapshot: Snapshot,
        subject: Subject,
        permission: PermissionReference,
        target: ObjectReference,
        now: number,
    ): Promise<boolean> {
        // resolve the subject in the object's governing scope, then decide on the object
        const scope = this.chain.governingScope(target);
        const access = await this.resolveAssured(snapshot, scope, subject, now);

        return (await this.check(snapshot, permission, target, access)).isAllowed;
    }

    /** Resolve a caller in a scope inside its transaction: subject sets, scope chain and roles. */
    async resolve(
        snapshot: Snapshot,
        scope: string,
        context: AccessContext,
        options: ResolveOptions = {},
    ): Promise<Access> {
        // start the commit watch, which cached accesses need
        const { links, isApproved = false, within } = options;
        const { database } = snapshot;
        const { commits } = database.state;
        commits.listen();

        // resolve while the watch misses commits every time
        const counted = database.state.environment.telemetry.context.active();
        if (!commits.isComplete) {
            Authorizer.#count(counted, CACHE_MISSES, { kind: "incomplete" });
            const inside = await Authorizer.#inside(snapshot, context, within);

            return Access.resolve(snapshot, scope, inside, this, options);
        }

        // bind a cached access, refusing stale access replicas
        const cache = this.cache(database);
        const key = this.#keyOf(scope, context, links, isApproved, within !== undefined);
        const answer = await cache.get(key, snapshot, context.now);
        if ("access" in answer) {
            const cached = answer.access;
            SpanPath.add(counted, { [CACHE_HITS]: 1 });
            this.#requireLive(database, cached.replicas, context.subject);

            // reuse the cached placement
            return cached.at(Authorizer.#placed(context, cached.context.placement));
        }
        Authorizer.#count(counted, CACHE_MISSES, answer.miss);

        // resolve recording its tables and reads, then cache it
        const tables = new Set<string>();
        const reads = new ReadSet();
        const generation = commits.generation;
        const recorded = snapshot.tracking(tables).recording(reads);
        const inside = await Authorizer.#inside(recorded, context, within);
        const access = await Access.resolve(recorded, scope, inside, this, options);
        await this.#put(snapshot, { tables, reads, generation }, [[key, access]], counted);

        return access;
    }

    /** Resolve a caller in the scopes a scope encloses, reading the uncached ones together. */
    async descend(
        snapshot: Snapshot,
        scope: string,
        below: readonly string[],
        context: AccessContext,
        options: ResolveOptions = {},
    ): Promise<Map<string, Access>> {
        // resolve the caller in the scope, recording its reads, which every scope below depends on
        const { isApproved = false, within } = options;
        const { database } = snapshot;
        const { commits } = database.state;
        const tables = new Set<string>();
        const reads = new ReadSet();
        const generation = commits.generation;
        const recorded = snapshot.tracking(tables).recording(reads);
        const access = await this.resolve(recorded, scope, context, options);

        // descend every time while the watch misses commits
        if (!commits.isComplete) {
            snapshot.reads?.add(reads);

            return await access.descend(snapshot, below);
        }

        // take each scope's cached access, keyed as a resolution of the same caller there
        const counted = database.state.environment.telemetry.context.active();
        const cache = this.cache(database);
        const found = new Map<string, Access>();
        const missing = new Map<string, string>();
        for (const enclosed of new Set(below)) {
            const key = this.#keyOf(enclosed, context, undefined, isApproved, within !== undefined);
            const answer = await cache.get(key, snapshot, context.now);
            if ("access" in answer) {
                SpanPath.add(counted, { [CACHE_HITS]: 1 });
                this.#requireLive(database, answer.access.replicas, context.subject);
                if (answer.access.scopes.some((each) => each.id === scope)) {
                    found.set(enclosed, answer.access.at(access.context));
                }
            } else {
                Authorizer.#count(counted, CACHE_MISSES, answer.miss);
                missing.set(enclosed, key);
            }
        }

        // descend to the others with the scope's reads and the caller's scopes, then cache each by key
        if (missing.size > 0) {
            await Authorizer.#inside(recorded, context, within);
            const descended = await access.descend(recorded, [...missing.keys()]);
            const keyed = [...descended].map(
                ([enclosed, each]) =>
                    [present(missing.get(enclosed), `the key of ${enclosed}`), each] as const,
            );
            await this.#put(snapshot, { tables, reads, generation }, keyed, counted);
            for (const [enclosed, each] of descended) {
                found.set(enclosed, each);
            }
        }
        // add the scope's reads alone when every scope below was cached
        else {
            snapshot.reads?.add(reads);
        }

        return found;
    }

    /** Cache accesses by key, unless read at a position, past a commit, unversioned or written. */
    async #put(
        snapshot: Snapshot,
        recorded: {
            /** The SQL names of the tables read. */
            readonly tables: ReadonlySet<string>;
            /** The rows and scans read. */
            readonly reads: ReadSet;
            /** The commit watch's generation before the reads. */
            readonly generation: number;
        },
        accesses: readonly (readonly [string, Access])[],
        counted: Context,
    ): Promise<void> {
        // add the reads to the snapshot's
        const { tables, reads, generation } = recorded;
        snapshot.reads?.add(reads);

        // cache the accesses, or count why not
        const { commits } = snapshot.database.state;
        const read = [
            ...new Set([
                ...tables,
                ...reads.tables.map((table) => table[TABLE].sqlName),
                ...REPLICA_TABLES,
            ]),
        ];
        const unversioned = read.find((table) => !commits.isVersioned(table));
        const isPositioned = snapshot.position !== undefined;
        if (!isPositioned && generation !== commits.generation) {
            Authorizer.#count(counted, CACHE_SKIPS, { kind: "generation" });
        } else if (unversioned !== undefined) {
            Authorizer.#count(counted, CACHE_SKIPS, { kind: "unversioned", table: unversioned });
        } else if (!isPositioned && (await snapshot.touched(reads)) !== undefined) {
            Authorizer.#count(counted, CACHE_SKIPS, { kind: "touched" });
        } else {
            const cache = this.cache(snapshot.database);
            for (const [key, access] of accesses) {
                if (!(await cache.put(key, access, read, reads, snapshot))) {
                    Authorizer.#count(counted, CACHE_SKIPS, { kind: "position" });
                }
            }
        }
    }

    /** Count a cache miss or skip on the span running, by its kind and table: `version note`. */
    static #count(counted: Context, name: string, reason: CacheMiss | CacheSkip): void {
        SpanPath.count(
            counted,
            name,
            "table" in reason ? `${reason.kind} ${reason.table}` : reason.kind,
        );
    }

    /** Add the caller's scopes to its placement. */
    static async #inside(
        snapshot: Snapshot,
        context: AccessContext,
        within: ResolveOptions["within"],
    ): Promise<AccessContext> {
        // read the scopes, adding them to the caller's placement
        if (within === undefined) {
            return context;
        }

        return Authorizer.#placed(context, [
            ...(context.placement ?? []),
            ...(await within(snapshot)),
        ]);
    }

    /** Set a caller's placement, unchanged when absent. */
    static #placed(context: AccessContext, placement: AccessContext["placement"]): AccessContext {
        return placement === undefined ? context : { ...context, placement };
    }

    /** Key a resolution by its inputs apart from time, caching the caller context once. */
    #keyOf(
        scope: string,
        context: AccessContext,
        links: readonly ScopeLink[] | undefined,
        isApproved: boolean,
        isWithin: boolean,
    ): string {
        // reuse the canonical caller context and combine it with scope and flags without re-sorting keys
        const caller = this.#contextKey(context);
        const flags = `${isApproved ? 1 : 0}${isWithin ? 1 : 0}`;
        if (links === undefined) {
            return `${caller}\0${scope}\0${flags}`;
        }
        const writtenLinks = canonicalize(
            links.map((link) => ({ ...link, movedTo: link.movedTo ?? null })),
        );

        return `${caller}\0${scope}\0${flags}\0${writtenLinks}`;
    }

    /** Write a caller context canonically once per instance, excluding time. */
    #contextKey(context: AccessContext): string {
        // reuse the context's canonical form when already written
        const known = this.#contexts.get(context);
        if (known !== undefined) {
            return known;
        }

        // write each caller list and attribute map once by reference
        const { subject, actors, groups, contacts, grants, permissions, credential } = context;
        const { linkSecrets, attributes, placement } = context;
        const writtenAttributes = this.#writtenAttributes(attributes);
        const writtenCredential = credential === undefined ? "" : canonicalize(credential);
        const writtenPlacement = placement === undefined ? "" : this.#written(placement);
        const written = [
            canonicalize(subject),
            this.#written(actors),
            this.#written(groups),
            this.#written(contacts),
            this.#written(grants),
            this.#written(permissions),
            this.#written(linkSecrets),
            writtenCredential,
            writtenAttributes,
            writtenPlacement,
        ].join("\0");
        this.#contexts.set(context, written);

        return written;
    }

    /** Write a caller attributes map canonically once per object reference. */
    #writtenAttributes(attributes: AccessContext["attributes"]): string {
        // reuse the map's canonical form, else canonicalize non-empty maps once
        const known = this.#attributes.get(attributes);
        if (known !== undefined) {
            return known;
        }
        let hasAttributes = false;
        for (const name in attributes) {
            if (Object.hasOwn(attributes, name)) {
                hasAttributes = true;
                break;
            }
        }
        const written = hasAttributes ? canonicalize(attributes) : "{}";
        this.#attributes.set(attributes, written);

        return written;
    }

    /** Build the cache key of a permission check on one object under a resolved access. */
    #decisionKeyOf(
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
    ): string {
        // key by caller, resolved access state, permission and target
        const caller = this.#keyOf(
            access.scope,
            access.context,
            undefined,
            access.permissions === undefined,
            access.isApproved,
        );
        const scopes = this.#written(access.scopes);
        const subjects = this.#written(access.authority.subjects);
        const permissions =
            access.permissions === undefined ? "" : this.#written(access.permissions);
        const flags = `${access.isSuspended ? 1 : 0}${access.isCapped ? 1 : 0}${access.moved?.scope ?? ""}`;

        return `${caller}\0${scopes}\0${subjects}\0${permissions}\0${access.roleKey}\0${flags}\0${PermissionReference.key(permission)}\0${ObjectReference.key(target)}`;
    }

    /** Write a list canonically once per list. */
    #written(list: readonly unknown[]): string {
        // reuse the list's canonical form, else write it once
        const known = this.#lists.get(list);
        if (known !== undefined) {
            return known;
        }
        const written = canonicalize(list);
        this.#lists.set(list, written);

        return written;
    }

    /** Read the cache of a database connection, made on first use. */
    cache(database: Pick<DatabaseConnection, "state">): AuthorizerCache {
        const known = this.#caches.get(database.state) ?? new AuthorizerCache();
        this.#caches.set(database.state, known);

        return known;
    }

    /** Read the telemetry scope of the environment a database runs in, made once per telemetry. */
    scope(database: Pick<DatabaseConnection, "state">): TelemetryScope {
        // take the scope made for the telemetry, else make it once
        const { telemetry } = database.state.environment;
        const scope =
            this.#scopes.get(telemetry) ??
            TelemetryScope.of(import.meta.destack.package, telemetry);
        this.#scopes.set(telemetry, scope);

        return scope;
    }

    /** Match a table's rows a caller may have a permission on: a superset `checkRows` decides. */
    candidates(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        source?: Table,
    ): Promise<SQL> {
        return new Lookup(this, snapshot, access).where(permission, source);
    }

    /** Match exactly the rows a caller has a permission on, when SQL alone decides it. */
    exact(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        table: Table,
    ): SQL | undefined {
        return new Lookup(this, snapshot, access).exact(permission, table);
    }

    /** Show a permission's rows to a caller: candidates in SQL, each decided by its tuple tree. */
    async visibility(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        source?: Table,
    ): Promise<Visibility> {
        return {
            candidates: await this.candidates(snapshot, permission, access, source),
            decide: async (rows) =>
                (await this.checkRows(snapshot, permission, access, rows)).permitted,
        };
    }

    /** Start reading the grants of rows in a scope chain from a snapshot, shared by all callers. */
    reader(snapshot: Snapshot, scopes: readonly ObjectReference[]): Reader {
        return new Reader(this, snapshot, scopes);
    }

    /** Decide whether a caller has a permission on one object, and until when. */
    async check(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<Decision> {
        // allow a permission the caller's stated sets decide on the object without its row
        if (this.#isStated(permission, target, access)) {
            return {
                isAllowed: true,
                ...(access.until === undefined ? {} : { until: access.until }),
            };
        }

        // check directly when sharing a caller's reader or while the commit watch is incomplete
        const { database } = snapshot;
        const { commits } = database.state;
        if (reader !== undefined || !commits.isComplete) {
            return this.#check(snapshot, permission, target, access, reader);
        }

        // reuse a cached decision when current, else check recording its tables and reads
        const cache = this.cache(database);
        const key = this.#decisionKeyOf(permission, target, access);
        const answer = await cache.getDecision(key, snapshot, access.context.now);
        if ("decision" in answer) {
            return answer.decision;
        }
        const tables = new Set<string>();
        const reads = new ReadSet();
        const generation = commits.generation;
        const recorded = snapshot.tracking(tables).recording(reads);
        const decision = await this.#check(recorded, permission, target, access);
        snapshot.reads?.add(reads);

        // keep the decision unless read past a commit, unversioned or written in the snapshot
        const read = [
            ...new Set([...tables, ...reads.tables.map((table) => table[TABLE].sqlName)]),
        ];
        const isPositioned = snapshot.position !== undefined;
        const isCacheable =
            (isPositioned || generation === commits.generation) &&
            read.every((table) => commits.isVersioned(table)) &&
            (isPositioned || (await snapshot.touched(reads)) === undefined);
        if (isCacheable) {
            await cache.putDecision(key, decision, read, reads, snapshot);
        }

        return decision;
    }

    /** Decide a permission on one object from its row and tuple tree. */
    async #check(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<Decision> {
        // read the object, a scope whose object row lives elsewhere by its ancestry row
        const declared = this.schema.requireMapping(target);
        const reading = reader ?? this.reader(snapshot, access.scopes);
        const found = await reading.row(declared, target);
        const isStanding =
            found === undefined &&
            declared.policy.definition.scope === true &&
            declared.table !== Scope.table;
        const mapping = isStanding ? TableMapping.ancestry(declared.policy) : declared;
        const row = isStanding ? await reading.row(mapping, target) : found;
        if (row === undefined) {
            return { isAllowed: false };
        }

        // allow a caller whose scope chain or row fields already grant the permission
        if (this.#permitsRow(permission, mapping, row, access)) {
            return {
                isAllowed: true,
                ...(access.until === undefined ? {} : { until: access.until }),
            };
        }

        // read the permission's tuple tree on the object
        const tree = await reading.tree(permission, row, mapping);
        const until = earliest([access.until, Authorizer.#grantsUntil(Tree.flatten(tree), access)]);

        // allow the caller when it passes the gate and its authority has the permission
        const isAllowed =
            (await this.#gate(snapshot, permission, mapping, row, access)) === undefined &&
            Tree.permits(tree, access);

        return { isAllowed, ...(until === undefined ? {} : { until }) };
    }

    /** Require the caller to have every permission on one object, reporting the first it lacks. */
    async require(
        snapshot: Snapshot,
        permissions: readonly PermissionReference[],
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<void> {
        // leave the permissions the caller's stated sets decide on the object without its row
        const undecided = permissions.filter(
            (permission) => !this.#isStated(permission, target, access),
        );
        if (undecided.length === 0) {
            return;
        }

        // decide each permission, sharing one reader only when checking several permissions at once
        const read =
            reader ?? (undecided.length > 1 ? this.reader(snapshot, access.scopes) : undefined);
        for (const permission of undecided) {
            const decision = await this.check(snapshot, permission, target, access, read);
            if (!decision.isAllowed) {
                await this.#refuse(snapshot, permission, target, access);
            }
        }
    }

    /** Decide which rows a role on the scope chain covers, reading only what the rows are in. */
    async #covers(
        permission: PermissionReference,
        mapping: TableMapping,
        rows: readonly { readonly row: Row; readonly evaluated: Access }[],
        reader: Reader,
    ): Promise<ReadonlySet<Row>> {
        // take the rows whose scope's roles give the permission, leaving out grants and gates
        const chained = rows.flatMap(({ row, evaluated }) =>
            evaluated.permissions === undefined &&
            evaluated.blocked(permission) === undefined &&
            evaluated.has(permission) &&
            TableMapping.scope(mapping, row) === evaluated.scope &&
            !this.schema.isLimited(mapping, row)
                ? [row]
                : [],
        );

        return new Set(await reader.open(mapping, chained));
    }

    /** Decide whether an ungated permission holds on a row without reading relationships. */
    #permitsRow(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        access: Access,
        seen: ReadonlySet<string> = new Set(),
    ): boolean {
        // refuse delegated grants and blocked gates
        if (access.permissions !== undefined || access.blocked(permission) !== undefined) {
            return false;
        }

        // allow a caller whose scope chain grants the permission on the row's scope, unless the row
        //  is limited or in something that may be
        if (
            access.has(permission) &&
            TableMapping.scope(mapping, row) === access.scope &&
            (access.owns(permission) ||
                (!this.schema.isLimited(mapping, row) &&
                    this.schema
                        .containerRelations(mapping)
                        .every((relation) => !TableMapping.isRelated(mapping, relation, row))))
        ) {
            return true;
        }

        // check the permission's own expression on same-type rows without reading relationships
        if (!mapping.policy.same(this.schema.policy(permission))) {
            return false;
        }
        const key = PermissionReference.key(permission);
        if (seen.has(key)) {
            return false;
        }
        const within = new Set([...seen, key]);

        return this.#permitsExpression(
            this.schema.expression(permission),
            mapping,
            row,
            access,
            within,
        );
    }

    /** Decide whether an expression holds on a row from its fields and the caller's authority. */
    #permitsExpression(
        expression: AccessExpression,
        mapping: TableMapping,
        row: Row,
        access: Access,
        seen: ReadonlySet<string>,
    ): boolean {
        switch (expression.kind) {
            case "relation": {
                // allow a field relation or a stated relation set matching the caller's authority
                const field = mapping.relations[expression.name];
                if (field !== undefined) {
                    const value = row[field.column];

                    return (
                        value !== null &&
                        value !== undefined &&
                        access.authority.matches(
                            Reader.fieldSubject(this.schema, expression.name, mapping, field, row),
                        )
                    );
                }

                return access.authority.matches({
                    ...Reader.object(mapping, row),
                    relation: expression.name,
                });
            }
            case "self": {
                // allow the principal the row represents
                const object = Reader.object(mapping, row);
                const subject =
                    mapping.policy.definition.isGlobal === true
                        ? { ...object, scope: Scope.universe.id }
                        : object;

                return access.authority.matches(subject);
            }
            case "permission":
                return this.#permitsRow(
                    mapping.policy.permission(expression.name),
                    mapping,
                    row,
                    access,
                    seen,
                );
            case "union":
                return expression.expressions.some((each) =>
                    this.#permitsExpression(each, mapping, row, access, seen),
                );
            case "intersection":
                return expression.expressions.every((each) =>
                    this.#permitsExpression(each, mapping, row, access, seen),
                );
            case "member":
                // allow the members of the scope, decided once for its rows
                return TableMapping.scope(mapping, row) === access.scope && access.isMember();
            case "contained":
            case "context":
            case "exclusion":
            case "granters":
            case "none":
            case "readers":
            case "resource":
            case "subjectSet":
            case "through":
                return false;
        }
    }

    /** Decide whether stated sets grant an ungated permission on an object without its row. */
    #isStated(permission: PermissionReference, target: ObjectReference, access: Access): boolean {
        // decide declared permissions only
        const { permissions } = this.schema.policy(permission).definition;

        // fail every condition, as the row is unread
        const object = { ...target, matches: () => false };

        return (
            Object.hasOwn(permissions, permission.name) &&
            access.allows(permission, object) &&
            access.blocked(permission) === undefined &&
            Authorizer.#states(this.schema.expression(permission), target, access.authority)
        );
    }

    /** Decide whether an expression holds on an object by the subject sets an authority states. */
    static #states(
        expression: AccessExpression,
        target: ObjectReference,
        authority: Authority,
    ): boolean {
        // hold a relation the authority states on the object, any or every branch of a set
        switch (expression.kind) {
            case "relation":
                return authority.matches({ ...target, relation: expression.name });
            case "union":
                return expression.expressions.some((each) =>
                    Authorizer.#states(each, target, authority),
                );
            case "intersection":
                return expression.expressions.every((each) =>
                    Authorizer.#states(each, target, authority),
                );
            case "contained":
            case "context":
            case "exclusion":
            case "granters":
            case "none":
            case "permission":
            case "member":
            case "readers":
            case "resource":
            case "self":
            case "subjectSet":
            case "through":
                return false;
        }
    }

    /** Find the lowest fresh assurance level allowing a refused caller, with elevation age. */
    async challenge(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        allows: (stepped: Access) => Promise<boolean>,
    ): Promise<StepUp | undefined> {
        // start from the caller's level and the elevation's, whichever is higher
        const context = access.context;
        const elevation = this.schema.elevated.get(PermissionReference.key(permission));
        const lowest = Math.max(
            AccessContext.assurance(context)?.level ?? 1,
            elevation?.assurance ?? 1,
        );

        // decide again at each level as if the caller authenticated just now
        for (let level = lowest; level <= HIGHEST_ASSURANCE; level++) {
            const assurance = { level, authenticatedAt: context.now };
            let credential: Credential | undefined;
            // step up a caller's own credential
            if (context.credential !== undefined) {
                credential = { ...context.credential, assurance };
            }
            // step up code acting for a person as the person's approval of this permission
            else if (Caller.isDelegated(context)) {
                const approval = PermissionReference.key(permission);
                credential = Credential.approval(
                    approval,
                    assurance,
                    permission.packageId,
                    context.now,
                );
            }
            const stepped = await this.resolve(snapshot, access.scope, {
                ...context,
                ...(credential === undefined ? {} : { credential }),
            });
            if (await allows(stepped)) {
                return {
                    assurance: level,
                    ...(elevation === undefined ? {} : { maxAge: elevation.maxAge }),
                };
            }
        }

        return undefined;
    }

    /** Refuse a denied caller for its gate: a step-up it can take, or its suspended scope. */
    async refusal(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: RefusedTarget,
        access: Access,
        allows: (access: Access) => Promise<boolean>,
    ): Promise<Error | undefined> {
        // challenge for step-up authentication first
        const stepUp = await this.challenge(snapshot, permission, access, allows);
        if (stepUp !== undefined) {
            return AccessError.of(
                "ASSURANCE_UNAUTHENTICATED",
                "authentication required: authentication assurance is too low",
                { data: { ...PermissionReference.denial(permission, target), ...stepUp } },
            );
        }
        // refuse a caller its suspended scope alone denies
        else if (access.isSuspended && (await allows(access.active()))) {
            return AccessError.of(
                "SCOPE_DENIED",
                `scope '${access.scope}' is forbidden: suspended`,
            );
        }

        return undefined;
    }

    /** Report whether an approval would let a denied caller use a permission. */
    async isApprovable(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        allows: (approved: Access) => Promise<boolean>,
    ): Promise<boolean> {
        // decide again as approved, where the scope's roles give the permission on approval
        if (!access.isWaiting(permission)) {
            return false;
        }
        const { scope, context } = access;
        const approved = await this.resolve(snapshot, scope, context, { isApproved: true });

        return await allows(approved);
    }

    /** List a page of a type's principals with a permission on one object now, by subject key. */
    async subjects(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        type: ObjectTypeReference,
        now: number,
        page: { readonly after?: string; readonly limit: number },
    ): Promise<Subject[]> {
        // read the permission's grants on the object with one reader of its scope chain
        const scope = this.chain.governingScope(target);
        const links = await Scope.chain(snapshot, scope);
        const reader = this.reader(
            snapshot,
            links.map((link) => link.object),
        );
        const row = await reader.row(this.schema.requireMapping(target), target);
        if (row === undefined) {
            throw AccessError.of("OBJECT_NOT_FOUND", `object '${target.id}' not found`);
        }
        const tree = await reader.tree(permission, row, this.schema.requireMapping(target));

        // expand the grants' subjects into the principals of the type
        const principals = await Authorizer.#principals(
            snapshot,
            Tree.flatten(tree).map((grant) => grant.subject),
        );
        const candidates = new Map(
            [...principals].filter(
                ([, subject]) => subject.packageId === type.packageId && subject.type === type.type,
            ),
        );

        // decide candidates after the cursor in parallel batches until the page is full
        const ordered = Authorizer.#after(candidates, page);
        const permitted: Subject[] = [];
        for (let index = 0; index < ordered.length && permitted.length < page.limit;) {
            const batchSize = page.limit - permitted.length;
            const batch = ordered.slice(index, index + batchSize);
            index += batch.length;
            const decisions = await Promise.all(
                batch.map(async ([, subject]) => {
                    const access = await this.resolveAssured(snapshot, scope, subject, now, links);
                    const decision = await this.check(snapshot, permission, target, access, reader);

                    return decision.isAllowed ? subject : undefined;
                }),
            );
            for (const allowed of decisions) {
                if (allowed !== undefined) {
                    permitted.push(allowed);
                }
            }
        }

        return permitted;
    }

    /** Expand a subject set into a page of its principals, through nested sets, by subject key. */
    async expand(
        snapshot: Snapshot,
        set: Subject,
        page: { readonly after?: string; readonly limit: number },
    ): Promise<Subject[]> {
        // expand the set, and log its size
        const principals = await Authorizer.#principals(snapshot, [set]);
        this.scope(snapshot.database).log.debug("destack.access.expand", {
            "destack.subject": Subject.key(set),
            "destack.count": principals.size,
        });

        return Authorizer.#after(principals, page)
            .slice(0, page.limit)
            .map(([, subject]) => subject);
    }

    /** Expand some subjects into their principals by key, walking their sets breadth first. */
    static async #principals(
        snapshot: Snapshot,
        subjects: readonly Subject[],
    ): Promise<Map<string, Subject>> {
        // walk from the subjects, each once
        const principals = new Map<string, Subject>();
        const seen = new Set<string>();
        for (let frontier = [...subjects]; frontier.length > 0;) {
            // keep each new principal, and the sets to expand next
            const sets: Subject[] = [];
            for (const subject of frontier) {
                const key = Subject.key(subject);
                if (seen.has(key) || Subject.isWildcard(subject)) {
                    continue;
                }
                seen.add(key);
                if (subject.relation === undefined) {
                    principals.set(key, subject);
                } else {
                    sets.push(subject);
                }
            }
            frontier = await Authorizer.#members(snapshot, sets);
        }

        return principals;
    }

    /** Order some subjects by key, after a page's cursor. */
    static #after(
        subjects: ReadonlyMap<string, Subject>,
        page: { readonly after?: string },
    ): [string, Subject][] {
        return [...subjects.entries()]
            .filter(([key]) => page.after === undefined || key > page.after)
            .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    }

    /** Decide whether a caller has a live relationship or role binding on a scope or in it. */
    async isRelatedIn(snapshot: Snapshot, scope: string, access: Access): Promise<boolean> {
        // find the scope's object on the access's chain, which lives in its enclosing scope
        const scoped = access.scopes.find((link) => link.id === scope);
        if (scoped === undefined) {
            throw AccessError.of("ACCESS_BROKEN", `access is not resolved in '${scope}'`);
        }

        // list the subjects the authority matches in the scope and its enclosing scope
        const wanted = new Map<string, readonly string[]>();
        const subjects: readonly Subject[] = [
            ...access.authority.subjects,
            anyone.reference("*", "*"),
        ];
        for (const objectScope of new Set([scope, scoped.scope])) {
            for (const subject of subjects) {
                // match an identity with its wildcards, a subject set exactly
                const isPlain = subject.relation === undefined;
                for (const subjectScope of isPlain ? [subject.scope, "*"] : [subject.scope]) {
                    for (const id of isPlain ? [subject.id, "*"] : [subject.id]) {
                        const tuple = [
                            objectScope,
                            subject.packageId,
                            subject.type,
                            subjectScope,
                            id,
                        ];
                        wanted.set(JSON.stringify(tuple), tuple);
                    }
                }
            }
        }

        // read those subjects' relationships in both scopes in one statement
        const rows = await snapshot.select(
            accessRelationship,
            ["objectScope", "subjectPackageId", "subjectType", "subjectScope", "subjectId"],
            [...wanted.values()],
        );

        // take the relationships on an object in the scope or on the scope itself
        const related = rows
            .filter(
                (row) =>
                    row.objectScope === scope ||
                    (row.objectId === scoped.id &&
                        row.objectPackageId === scoped.packageId &&
                        row.objectType === scoped.type),
            )
            .map((row) => Table.record(accessRelationship, row));

        // select one that counts, whose subject and conditions pass
        return related.some(
            (row) =>
                this.schema.accepts(row) &&
                access.authority.matches(row.subject) &&
                (!row.isMemberOnly || access.isMember()) &&
                new TupleCondition(row).failure(access.context) === undefined,
        );
    }

    /** Decide whether the caller is an owner of one object. */
    async isOwner(snapshot: Snapshot, target: ObjectReference, access: Access): Promise<boolean> {
        // deny a missing object
        const mapping = this.schema.requireMapping(target);
        const reader = this.reader(snapshot, access.scopes);
        const row = await reader.row(mapping, target);
        if (row === undefined) {
            return false;
        }

        // read the owner bindings on or above the object
        const tree = await reader.ownership(row, mapping);

        return Tree.permits(tree, access);
    }

    /** Check a permission on each row, returning the caller's permitted positions and expiry. */
    checkRows(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        rows: readonly Row[],
        reader = this.reader(snapshot, access.scopes),
        below: ReadonlyMap<string, Access> = new Map(),
    ): Promise<RowAccess> {
        return this.#checkRows(snapshot, permission, access, rows, reader, below);
    }

    /** Decide each row's permission by the caller's access in its scope and its grant tree. */
    async #checkRows(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        rows: readonly Row[],
        reader: Reader,
        below: ReadonlyMap<string, Access>,
    ): Promise<RowAccess> {
        // decide each row by the caller's access in the row's scope
        const mapping = this.schema.requireMapping(permission);
        const accesses = rows.map((row) => below.get(TableMapping.scope(mapping, row)) ?? access);
        for (const enclosed of below.values()) {
            reader.record(enclosed.scopes);
        }

        // allow rows the caller's scope chain or row fields already grant, reading grant trees only for the rest
        const evaluatedRows = zip(rows, accesses);
        const unpermitted = evaluatedRows.flatMap(([row, evaluated], position) =>
            Authorizer.#isListed(mapping, row, evaluated) &&
            this.#permitsRow(permission, mapping, row, evaluated)
                ? []
                : [{ position, row, evaluated }],
        );

        // allow the rows the chain's roles cover, as nothing they are in is limited
        const listed = unpermitted.filter(({ row, evaluated }) =>
            Authorizer.#isListed(mapping, row, evaluated),
        );
        const covered = await this.#covers(permission, mapping, listed, reader);
        const unchecked = unpermitted.filter(({ row }) => !covered.has(row));
        if (unchecked.length === 0) {
            const until = earliest([access.until, ...accesses.map((evaluated) => evaluated.until)]);

            return {
                permitted: new Set(rows.map((_, position) => position)),
                ...(until === undefined ? {} : { until }),
                refused: { gate: 0, chain: 0, tree: 0 },
            };
        }

        // read the unchecked rows' grant trees and gates
        const trees = await reader.trees(
            permission,
            unchecked.map(({ row }) => row),
        );
        const gates = await Promise.all(
            unchecked.map(({ row, evaluated }) =>
                this.#gate(snapshot, permission, mapping, row, evaluated),
            ),
        );
        const until = earliest([
            access.until,
            ...accesses.map((evaluated) => evaluated.until),
            ...zip(unchecked, trees).map(([{ evaluated }, tree]) =>
                Authorizer.#grantsUntil(Tree.flatten(tree), evaluated),
            ),
        ]);

        // decide each unchecked row at its first refusing step: the gate, the caller's chain, then the grant tree
        const steps: ("permitted" | "gate" | "chain" | "tree")[] = rows.map(() => "permitted");
        for (const [index, [{ position, row, evaluated }, tree]] of zip(
            unchecked,
            trees,
        ).entries()) {
            // refused at the gate
            if (gates[index] !== undefined) {
                steps[position] = "gate";
            }
            // outside the caller's chain
            else if (!Authorizer.#isListed(mapping, row, evaluated)) {
                steps[position] = "chain";
            }
            // without a tree allowing the caller
            else if (!Tree.permits(tree, evaluated)) {
                steps[position] = "tree";
            }
        }

        // allow the permitted rows, counting the refused ones by step
        const permitted = steps.flatMap((step, position) =>
            step === "permitted" ? [position] : [],
        );
        const count = (refusing: string) => steps.filter((step) => step === refusing).length;
        const refused = { gate: count("gate"), chain: count("chain"), tree: count("tree") };

        return {
            permitted: new Set(permitted),
            ...(until === undefined ? {} : { until }),
            refused,
        };
    }

    /** Explain a caller's permission on one object: the gate and each tuple's failure. */
    async explain(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
    ): Promise<Explanation> {
        // read the object as a row of its type
        if (permission.packageId !== target.packageId || permission.type !== target.type) {
            throw AccessError.of(
                "PERMISSION_TYPE_INVALID",
                "permission is invalid: must belong to the object's type",
            );
        }
        const mapping = this.schema.requireMapping(target);
        const reader = this.reader(snapshot, access.scopes);
        const found = await reader.row(mapping, target);
        if (found === undefined) {
            throw AccessError.of("OBJECT_NOT_FOUND", `${target.type} '${target.id}' not found`);
        }

        // decide the authority by the permission's tree, explained for the caller
        const blocked = await this.#gate(snapshot, permission, mapping, found, access);
        const tree = await reader.tree(permission, found);

        // read the names of the roles the tree binds and the roles giving the permission
        const giving = access.roles(permission).toSorted();
        const ids = new Set([
            ...Tree.flatten(tree).flatMap((tuple) =>
                tuple.path.filter((step) => step.kind === "role").map((step) => step.name),
            ),
            ...giving,
        ]);
        const rows = await snapshot.select(
            accessRole,
            ["id"],
            [...ids].map((id) => [id]),
        );
        const roles = new Map<string, string>([
            [OWNER_ROLE.id, OWNER_ROLE.name],
            ...rows.map((row): [string, string] => [row.id, row.name]),
        ]);

        return {
            permission,
            object: target,
            isAllowed: blocked === undefined && Tree.permits(tree, access),
            ...(blocked === undefined ? {} : { gate: blocked }),
            tree: Tree.explain(tree, access, roles),
            paths: Tree.paths(tree, access, roles),
            roles: giving.map((id) => present(roles.get(id), `the name of role '${id}'`)),
        };
    }

    /** Refuse a caller a permission on one object, with a step-up challenge when one allows it. */
    async #refuse(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
    ): Promise<never> {
        const refused = await this.refusal(
            snapshot,
            permission,
            target,
            access,
            async (each) => (await this.check(snapshot, permission, target, each)).isAllowed,
        );
        throw (
            refused ??
            AccessError.of(
                "PERMISSION_DENIED",
                PermissionReference.forbidden(permission, target, access.context.subject),
                { data: PermissionReference.denial(permission, target) },
            )
        );
    }

    /** Report whether a caller's grants allow a permission on a row. */
    async allows(
        snapshot: Snapshot,
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        access: Access,
    ): Promise<boolean> {
        // read the related rows, then decide the row
        const related = await this.#derived(snapshot, permission, mapping, row);
        const object = Access.object(access.scope, mapping, row);

        return access.allows(permission, object, related);
    }

    /** Read the gate a request fails on a row before any grant. */
    async #gate(
        snapshot: Snapshot,
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
        access: Access,
    ): Promise<ReturnType<Access["gate"]>> {
        // refuse a request that its credential, elevation or suspension refuses
        const related =
            access.permissions === undefined
                ? undefined
                : await this.#derived(snapshot, permission, mapping, row);

        return access.gate(permission, mapping, row, related);
    }

    /** Report whether a listed row is the mapped type's, in or published to the caller's chain. */
    static #isListed(mapping: TableMapping, row: Row, access: Access): boolean {
        // require the row's scope on the chain or the type publishing to it, and the mapped type in a shared table
        const definition = mapping.policy.definition;
        const scope = TableMapping.scope(mapping, row);
        const isChained =
            scope === access.scope ||
            access.scopes.some((object) => object.scope === scope) ||
            mapping.policy.publishesTo(access);
        const isTyped =
            mapping.isShared !== true ||
            (row["packageId"] === definition.packageId && row["type"] === definition.name);

        return isChained && isTyped;
    }

    /** Read the objects a permission derives from through field relations. */
    async #derived(
        snapshot: Snapshot,
        permission: PermissionReference,
        mapping: TableMapping,
        row: Row,
    ): Promise<Related> {
        // walk the permission's sources on each object, each permission on each object once
        const related = new Map<string, Map<string, ObjectReference>>();
        const visited = new Set<string>();
        const pending = [{ permission, mapping, row }];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const id = TableMapping.text(next.row, next.mapping.id);
            const visit = `${id} ${next.permission.name}`;

            // stop at a scope asked about its objects, as it has none of their fields
            const { packageId, name } = next.mapping.policy.definition;
            const isOwn = packageId === next.permission.packageId && name === next.permission.type;
            if (isOwn && !visited.has(visit)) {
                visited.add(visit);
                const scope = TableMapping.scope(next.mapping, next.row);
                const object = Access.object(scope, next.mapping, next.row);
                for (const source of this.schema.sources(next.permission, object)) {
                    pending.push(...(await this.#followed(snapshot, next, source, related)));
                }
            }
        }

        return related;
    }

    /** Follow one source of a permission on a row, to the same row or a related one. */
    async #followed(
        snapshot: Snapshot,
        from: {
            readonly permission: PermissionReference;
            readonly mapping: TableMapping;
            readonly row: Row;
        },
        source: Source,
        related: Map<string, Map<string, ObjectReference>>,
    ): Promise<{ permission: PermissionReference; mapping: TableMapping; row: Row }[]> {
        // follow a source on the same row
        if (source.relation === undefined) {
            return [{ ...from, permission: { ...from.permission, name: source.permission } }];
        }

        // record the object the relation refers to, none for an empty field
        const target = await this.schema.related(snapshot, from.mapping, source.relation, from.row);
        if (target === undefined) {
            return [];
        }
        const id = TableMapping.text(from.row, from.mapping.id);
        const relations = related.get(id) ?? new Map<string, ObjectReference>();
        relations.set(source.relation, target);
        related.set(id, relations);

        // read the target's row where its permission derives further
        const derived = { packageId: target.packageId, type: target.type, name: source.permission };
        const mapping = this.schema.mapping(derived);
        if (mapping === undefined || this.schema.sources(derived).length === 0) {
            return [];
        }
        const [found] = await TableMapping.read(snapshot, mapping, target.scope, [target.id]);

        return found === undefined ? [] : [{ permission: derived, mapping, row: found }];
    }

    /** Take the next time any grant may start or stop passing, absent if never. */
    static #grantsUntil(grants: readonly Tuple[], access: Access): number | undefined {
        const context = access.context;

        return earliest(
            grants.flatMap((grant) => [
                grant.condition?.until(context),
                ...grant.arrows.map((arrow) => arrow.until(context)),
            ]),
        );
    }

    /** Read the members of subject sets: the subjects of their objects' set relation. */
    static async #members(snapshot: Snapshot, sets: readonly Subject[]): Promise<Subject[]> {
        // read nothing for no sets
        if (sets.length === 0) {
            return [];
        }

        // read the relationships of each set's relation
        const wanted = new Set(sets.map((set) => Subject.key(set)));
        const rows = await Relationship.readByObject(
            snapshot,
            sets.map((set) => ({
                packageId: set.packageId,
                type: set.type,
                scope: set.scope,
                id: set.id,
            })),
        );

        return rows
            .map((row) => Relationship.decode(row))
            .filter(
                (relationship) =>
                    "relation" in relationship &&
                    wanted.has(
                        Subject.key({ ...relationship.object, relation: relationship.relation }),
                    ),
            )
            .map((relationship) => relationship.subject);
    }

    /** Delete the rows whose cascading relation has a deleted subject, as ON DELETE CASCADE. */
    cascade(transaction: Transaction, subject: Subject): Promise<void> {
        return this.scope(transaction.database).span("destack.access.cascade", {}, () =>
            this.#cascade(transaction, subject),
        );
    }

    /** Cascade a removed subject through the field relations and relationships naming it. */
    async #cascade(transaction: Transaction, subject: Subject): Promise<void> {
        // end its relationships and those of its sets, but one an object must keep
        const named = await transaction
            .view()
            .select(
                accessRelationship,
                ["subjectPackageId", "subjectType", "subjectScope", "subjectId"],
                [[subject.packageId, subject.type, subject.scope, subject.id]],
            );
        const ended = named
            .map((row) => Table.record(accessRelationship, row))
            .filter((row) => !this.isRequired(Relationship.decode(row)));
        await transaction.write(
            ...ended.map((row) => ({ table: accessRelationship, before: row, after: null })),
        );

        // find the field relations that cascade and accept the subject
        const cascading = [...this.schema.tableMappings.values()].flatMap((mapping) =>
            Object.entries(mapping.policy.definition.relations ?? {})
                .filter(([, relation]) => relation.onDelete === "cascade")
                .filter(([, relation]) => accepts(relation, subject))
                .map(([name]) => ({ mapping, name, column: mapping.relations[name] })),
        );

        // delete the rows with the subject: by its typed columns, else by its id within its type
        for (const { mapping, name, column } of cascading) {
            if (column === undefined) {
                throw new TypeError(`relation '${name}' can only cascade from a column`);
            }
            const typed = column.subject;
            const definition = mapping.table[TABLE];
            const compared = [
                definition.compare(column.column, subject.id),
                ...(typed === undefined
                    ? []
                    : [
                          definition.compare(typed.packageId, subject.packageId),
                          definition.compare(typed.type, subject.type),
                          definition.compare(typed.scope, subject.scope),
                      ]),
            ];
            const rows = await transaction.read(mapping.table).findMany({
                where: { AND: compared },
            });
            await transaction.write(
                ...rows.map((row) => ({ table: mapping.table, before: row, after: null })),
            );
        }
    }
}
