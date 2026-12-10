import {
    type ReplicaInclusion,
    replicaInclusionTables,
    ReplicaSet,
    Scope,
    type ScopeLink,
    ObjectReference,
    ObjectTypeReference,
    Subject,
} from "@destack/sync";
import type { Authority } from "./authority.ts";
import { type SQL, Table, TABLE, type Row, type SelectRecord } from "@destack/db";
import {
    type DatabaseConnection,
    type Transaction,
    Snapshot,
    type Visibility,
    ReadSet,
} from "@destack/db/database";
import { PackageId } from "@destack/package";
import { canonicalize, Identifier, nth, type UuidEnvironment, schema, zip } from "@destack/schema";
import { AccessError } from "../error/index.ts";
import { Manager } from "../manager/manager.ts";
import { PermissionReference, type Policy } from "../declare/policy.ts";
import { type AccessExpression } from "../declare/expression.ts";
import { accepts } from "../declare/subject.ts";
import { ACCESS_PACKAGE_ID, anyone } from "../declare/principal.ts";
import { AccessContext, Caller, Credential } from "../context/context.ts";
import { HIGHEST_ASSURANCE, type StepUp } from "../context/elevation.ts";
import { accessRelationship } from "../relationship/table.ts";
import { Relationship } from "../relationship/relationship.ts";
import type { Creation } from "./authorization.ts";
import { OWNER_ROLE } from "../role/table.ts";
import { earliest, Access, type Related } from "./access.ts";
import { TupleCondition } from "./condition.ts";
import type { Decision, Explanation } from "./decision.ts";
import { Reader, Tree, type Tuple } from "./tuple.ts";
import { type BoundObject, Lookup } from "./lookup.ts";
import { TableMapping } from "./mapping.ts";
import { type Environment, SpanPath } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type { RowAccess } from "./schema.ts";
import { ScopeChain } from "./chain.ts";
import { CHAIN_PUBLICATION } from "../replica/replica.ts";
import { AccessSchema } from "./schema.ts";

/** The resolved accesses kept per database: a few per active caller and scope, about 1 KB each. */
const KEPT_ACCESSES = 4096;

/** The SQL names of the tables of the replicas a live check reads, which a kept access read too. */
const INCLUSION_TABLES = replicaInclusionTables.map((table) => table[TABLE].sqlName);

/** The SQL name of the relationship table, whose version a kept read of bindings follows. */
const RELATIONSHIPS = accessRelationship[TABLE].sqlName;

/** The span attribute counting resolutions by outcome: kept, missed or unkept, with the reason. */
const RESOLUTIONS = "destack.access.resolutions";

/** A resolved access kept for later calls, current while its tables stay at their versions. */
interface KeptAccess {
    /** The access, bound again to each later call. */
    readonly access: Access;
    /** The SQL names of the tables its resolution read. */
    readonly tables: readonly string[];
    /** The commit version of each table when it resolved. */
    readonly versions: readonly number[];
    /** The rows and scans its resolution read, added to each later call's reads. */
    readonly reads: ReadSet;
    /** The time a subject set, role or elevation it read changes, absent for never. */
    readonly until: number | undefined;
}

/** A database's bindings to an authority, current while its relationship table stays unchanged. */
interface KeptBound {
    /** The objects the bindings sit on, all past the bound, shared with calls while it reads. */
    readonly bound: Promise<"all" | readonly BoundObject[]>;
    /** The relationship table's commit version before the read. */
    readonly version: number;
    /** The rows the read scanned, added to each later call's reads. */
    readonly reads: ReadSet;
}

/** How an access resolves beyond its scope and caller. */
export interface ResolveOptions {
    /** The scope's chain, when the caller read it in the same snapshot already. */
    readonly links?: readonly ScopeLink[];
    /** The approvals the decision assumes, none by default. */
    readonly assumed?: number;
    /** The signal stopping the wait for live access replicas. */
    readonly signal?: AbortSignal;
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

    /** Refuse a chain whose access replica stays stale for a lag, returning the replicas read. */
    async requireLive(
        database: DatabaseConnection,
        chain: readonly string[],
        subject: Subject,
        signal?: AbortSignal,
    ): Promise<readonly ReplicaInclusion[]> {
        // pass the server at once, reading none
        if (this.#isServer(subject)) {
            return [];
        }

        // read the replicas including the chain, then require them live
        const inclusions = await new ReplicaSet(database).inclusions(chain);
        await this.#requireLive(database, chain, subject, inclusions, signal);

        return inclusions;
    }

    /** Refuse a chain whose replicas, read before, stay stale for a lag, except to its server. */
    async #requireLive(
        database: DatabaseConnection,
        chain: readonly string[],
        subject: Subject,
        inclusions: readonly ReplicaInclusion[],
        signal: AbortSignal | undefined,
    ): Promise<void> {
        // pass the server and a live chain at once
        const { lag } = this.schema;
        const isLive =
            new ReplicaSet(database).stale(CHAIN_PUBLICATION, inclusions, lag) === undefined;
        if (this.#isServer(subject) || isLive) {
            return;
        }

        // wait a lag for a stale replica's next page, until stopped, then refuse it
        const timeout = database.state.clock.timeout(lag);
        const deadline = signal === undefined ? timeout : AbortSignal.any([timeout, signal]);
        const stale = await this.scope(database).span(
            "destack.access.replica.wait",
            { "destack.access.scopes": [...chain] },
            () => new ReplicaSet(database).waitLive(CHAIN_PUBLICATION, chain, lag, deadline),
        );
        signal?.throwIfAborted();
        if (stale !== undefined) {
            throw AccessError.of(
                "REPLICA_UNAVAILABLE",
                `access replica of '${stale}' is unavailable: no page within ${lag} ms`,
            );
        }
    }

    /** Report whether a subject is the server, whose calls skip the live check. */
    #isServer(subject: Subject): boolean {
        return this.server !== undefined && Subject.same(this.server, subject);
    }

    /** The canonical form of each caller list a key wrote, by list. */
    readonly #lists = new WeakMap<readonly unknown[], string>();

    /** The resolved accesses kept per database connection, by caller, scope and links. */
    readonly #accesses = new WeakMap<DatabaseConnection["state"], Map<string, KeptAccess>>();

    /** This database's bindings to each authority, kept per database connection. */
    readonly #bounds = new WeakMap<DatabaseConnection["state"], WeakMap<Authority, KeptBound>>();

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
    ): SelectRecord<typeof accessRelationship>[] {
        return (creation.relationships ?? []).map((request) => {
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

            return {
                ...Relationship.encode(relationship),
                revision: 1,
                ...Manager.values(null),
            };
        });
    }

    /** Require a relationship with an accepted subject and a future expiry. */
    validate(
        request: {
            readonly object: ObjectReference;
            readonly subject?: Subject;
            readonly expiresAt?: number | null;
        } & ({ readonly relation: string } | { readonly role: string }),
        now: number,
    ): void {
        // read the subject, the expiry and whether the relationship binds a role
        const subject = request.subject;
        const expiresAt = request.expiresAt ?? null;
        const isRole = "role" in request;

        // require a subject the relation accepts
        if (
            "relation" in request &&
            subject !== undefined &&
            !accepts(
                this.schema.relation(this.schema.policy(request.object), request.relation),
                subject,
            )
        ) {
            throw AccessError.of(
                "SUBJECT_INVALID",
                `subject is invalid: wrong type for relation '${request.relation}'`,
            );
        }
        // refuse a wildcard as a role's subject
        else if (isRole && subject !== undefined && (subject.id === "*" || subject.scope === "*")) {
            throw AccessError.of(
                "WILDCARD_ROLE_INVALID",
                "role binding is invalid: a role cannot bind to a wildcard",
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
        // start the commit watch, which kept accesses need
        const { links, assumed = 0, signal } = options;
        const { database } = snapshot;
        const { commits } = database.state;
        commits.listen();

        // resolve at a position, or while the watch misses commits, every time
        const counted = database.state.environment.telemetry.context.active();
        if (snapshot.position !== undefined || !commits.isComplete) {
            const reason = snapshot.position === undefined ? "watching" : "positioned";
            SpanPath.count(counted, RESOLUTIONS, `missed ${reason}`);

            return Access.resolve(snapshot, scope, context, this, options);
        }

        // bind a kept access no commit or write changed since, before its expiry, adding its reads
        const kept = this.#kept(database.state);
        const key = this.#keyOf(scope, context, links, assumed);
        const known = kept.get(key);
        const missed =
            known === undefined ? "absent" : await Authorizer.#stale(known, snapshot, context);
        if (known !== undefined && missed === undefined) {
            // require the chain's access replicas live on the clock, then add the reads
            SpanPath.count(counted, RESOLUTIONS, "kept");
            const chain = known.access.scopes.map((link) => link.id);
            await this.#requireLive(
                database,
                chain,
                context.subject,
                known.access.replicas,
                signal,
            );
            snapshot.reads?.add(known.reads);

            return known.access.at(context);
        }
        SpanPath.count(counted, RESOLUTIONS, `missed ${missed}`);

        // resolve recording its tables and reads, adding the reads to the snapshot's
        const tables = new Set<string>();
        const reads = new ReadSet();
        const generation = commits.generation;
        const access = await Access.resolve(
            snapshot.tracking(tables).recording(reads),
            scope,
            context,
            this,
            options,
        );
        snapshot.reads?.add(reads);

        // keep it once no commit came meanwhile and the snapshot wrote none of the rows it read
        const read = [...tables, ...INCLUSION_TABLES];
        const unkept = await Authorizer.#unkept(snapshot, read, reads, generation);
        if (unkept === undefined) {
            kept.delete(key);
            kept.set(key, {
                access,
                tables: read,
                versions: commits.versions(read),
                reads,
                until: access.until,
            });
            for (const oldest of kept.keys()) {
                if (kept.size <= KEPT_ACCESSES) {
                    break;
                }
                kept.delete(oldest);
            }
        }
        // count why it stays unkept
        else {
            SpanPath.count(counted, RESOLUTIONS, `unkept ${unkept}`);
        }

        return access;
    }

    /** Read why a kept access is stale, with the table that changed, none while current. */
    static async #stale(
        known: KeptAccess,
        snapshot: Snapshot,
        context: AccessContext,
    ): Promise<string | undefined> {
        // read its expiry and the first of its tables a commit changed
        const { commits } = snapshot.database.state;
        const isExpired =
            !Number.isFinite(context.now) ||
            (known.until !== undefined && context.now >= known.until);
        const committed = zip(
            known.tables,
            zip(commits.versions(known.tables), known.versions),
        ).find(([, [version, read]]) => version !== read);

        // the time passed its expiry
        if (isExpired) {
            return "expired";
        }
        // a commit changed one of its tables
        else if (committed !== undefined) {
            return `committed ${committed[0]}`;
        }

        // the snapshot wrote a row it read, or none
        const written = await snapshot.touched(known.reads);

        return written === undefined ? undefined : `written ${written.table[TABLE].sqlName}`;
    }

    /** Read why a resolution stays unkept, with the table that changed, none to keep it. */
    static async #unkept(
        snapshot: Snapshot,
        tables: readonly string[],
        reads: ReadSet,
        generation: number,
    ): Promise<string | undefined> {
        // a commit came meanwhile
        const { commits } = snapshot.database.state;
        if (generation !== commits.generation) {
            return "committed";
        }
        // a table it read has no commit version
        else if (!tables.every((table) => commits.isVersioned(table))) {
            return "unversioned";
        }

        // the snapshot wrote a row it read, or none
        const written = await snapshot.touched(reads);

        return written === undefined ? undefined : `written ${written.table[TABLE].sqlName}`;
    }

    /** Key a resolution by its inputs apart from time, each list of the caller written once. */
    #keyOf(
        scope: string,
        context: AccessContext,
        links: readonly ScopeLink[] | undefined,
        assumed: number,
    ): string {
        // write the caller's lists once per list, which every call of a session shares
        const { subject, actors, groups, contacts, grants, credential, linkSecrets, attributes } =
            context;
        const lists = [actors, groups, contacts, grants, linkSecrets].map((list) =>
            this.#written(list),
        );

        return canonicalize({
            scope,
            subject,
            lists,
            credential: credential ?? null,
            attributes,
            approvers: context.approvers ?? null,
            links: links?.map((link) => ({ ...link, movedTo: link.movedTo ?? null })) ?? null,
            assumed,
        });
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

    /** Read the accesses kept for a database's connection, made on first use. */
    #kept(state: DatabaseConnection["state"]): Map<string, KeptAccess> {
        const known = this.#accesses.get(state) ?? new Map<string, KeptAccess>();
        this.#accesses.set(state, known);

        return known;
    }

    /** Read the objects this database's bindings to an authority sit on, kept until a commit. */
    async bound(snapshot: Snapshot, authority: Authority): Promise<"all" | readonly BoundObject[]> {
        // read at a position, or while the watch misses commits, every time
        const { state } = snapshot.database;
        const { commits } = state;
        commits.listen();
        if (
            snapshot.position !== undefined ||
            !commits.isComplete ||
            !commits.isVersioned(RELATIONSHIPS)
        ) {
            return Lookup.readBound(snapshot, authority);
        }

        // read every time in a snapshot that wrote relationships
        const reads = new ReadSet();
        reads.rows(accessRelationship, {});
        if ((await snapshot.touched(reads)) !== undefined) {
            return Lookup.readBound(snapshot, authority);
        }

        // take a kept read no commit changed since, adding its reads
        const kept = this.#bounds.get(state) ?? new WeakMap<Authority, KeptBound>();
        this.#bounds.set(state, kept);
        const known = kept.get(authority);
        const version = nth(commits.versions([RELATIONSHIPS]), 0);
        if (known?.version === version) {
            snapshot.reads?.add(known.reads);

            return known.bound;
        }

        // read it, sharing the read with calls meanwhile, and keep none that fails
        const bound = Lookup.readBound(snapshot, authority);
        const read = { bound, version, reads };
        kept.set(authority, read);
        bound.catch(() => {
            if (kept.get(authority) === read) {
                kept.delete(authority);
            }
        });

        return bound;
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
    check(
        snapshot: Snapshot,
        permission: PermissionReference,
        target: ObjectReference,
        access: Access,
        reader?: Reader,
    ): Promise<Decision> {
        return this.#check(snapshot, permission, target, access, reader);
    }

    /** Decide a permission on one object from its row and tuple tree. */
    async #check(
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

        // decide each permission by its tuple tree, through one reader of the object's grants
        const read = reader ?? this.reader(snapshot, access.scopes);
        for (const permission of undecided) {
            const decision = await this.check(snapshot, permission, target, access, read);
            if (!decision.isAllowed) {
                await this.#refuse(snapshot, permission, target, access);
            }
        }
    }

    /** Decide whether stated sets grant an ungated permission on an object without its row. */
    #isStated(permission: PermissionReference, target: ObjectReference, access: Access): boolean {
        // decide declared permissions alone, leaving others to refuse on the row
        const { permissions } = this.schema.policy(permission).definition;

        return (
            Object.hasOwn(permissions, permission.name) &&
            access.allows(permission, target) &&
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
                return authority.isMember({ ...target, relation: expression.name });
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
        access: Access,
        allows: (access: Access) => Promise<boolean>,
    ): Promise<Error | undefined> {
        // challenge for step-up authentication first
        const stepUp = await this.challenge(snapshot, permission, access, allows);
        if (stepUp !== undefined) {
            return AccessError.of(
                "ASSURANCE_UNAUTHENTICATED",
                "authentication required: authentication assurance is too low",
                { data: stepUp },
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

    /** Read the fewest approvals letting a denied caller use a permission, absent for none. */
    async requiredApprovals(
        snapshot: Snapshot,
        permission: PermissionReference,
        access: Access,
        allows: (approved: Access) => Promise<boolean>,
    ): Promise<number | undefined> {
        // decide again at each count the scope's roles give the permission at, fewest first
        for (const approvals of access.waiting(permission)) {
            const { scope, context } = access;
            const approved = await this.resolve(snapshot, scope, context, { assumed: approvals });
            if (await allows(approved)) {
                return approvals;
            }
        }

        return undefined;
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
            return [];
        }
        const tree = await reader.tree(permission, row, this.schema.requireMapping(target));

        // expand the grants' subject sets into the principals of the type
        const candidates = new Map<string, Subject>();
        const seen = new Set<string>();
        for (
            let frontier = Tree.flatten(tree).map((grant) => grant.subject);
            frontier.length > 0;
        ) {
            const sets: Subject[] = [];
            for (const subject of frontier) {
                const key = Subject.key(subject);
                if (seen.has(key) || subject.id === "*") {
                    continue;
                }
                seen.add(key);
                if (subject.relation !== undefined) {
                    sets.push(subject);
                } else if (subject.packageId === type.packageId && subject.type === type.type) {
                    candidates.set(key, subject);
                }
            }
            frontier = await Authorizer.#members(snapshot, sets);
        }

        // decide the candidates after the page's cursor in key order until the page is full
        const ordered = [...candidates.entries()]
            .filter(([key]) => page.after === undefined || key > page.after)
            .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
        const permitted: Subject[] = [];
        for (const [, subject] of ordered) {
            if (permitted.length === page.limit) {
                break;
            }
            const access = await this.resolveAssured(snapshot, scope, subject, now, links);
            if ((await this.check(snapshot, permission, target, access, reader)).isAllowed) {
                permitted.push(subject);
            }
        }

        return permitted;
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

        // select a relationship on an object in the scope or on the scope itself, whose subject and conditions pass
        return rows.some(
            (row) =>
                (row.objectScope === scope ||
                    (row.objectId === scoped.id &&
                        row.objectPackageId === scoped.packageId &&
                        row.objectType === scoped.type)) &&
                access.authority.isMember(
                    Relationship.decode(Table.record(accessRelationship, row)).subject,
                ) &&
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

        // read the rows' grant trees
        const decided = zip(zip(rows, accesses), await reader.trees(permission, rows));
        const until = earliest([
            access.until,
            ...decided.map(([[, evaluated], tree]) =>
                earliest([evaluated.until, Authorizer.#grantsUntil(Tree.flatten(tree), evaluated)]),
            ),
        ]);

        // allow the rows of the caller's chain that pass the gate with a tree allowing the caller
        const gates = await Promise.all(
            decided.map(([[row, evaluated]]) =>
                this.#gate(snapshot, permission, mapping, row, evaluated),
            ),
        );
        const permitted = decided.flatMap(([[row, evaluated], tree], position) =>
            gates[position] === undefined &&
            Authorizer.#isListed(mapping, row, evaluated) &&
            Tree.permits(tree, evaluated)
                ? [position]
                : [],
        );

        return { permitted: new Set(permitted), ...(until === undefined ? {} : { until }) };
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

        // decide the authority by the permission's tree, and by each tuple alone
        const blocked = await this.#gate(snapshot, permission, mapping, found, access);
        const tree = await reader.tree(permission, found);
        const tuples = Tree.flatten(tree).flatMap((tuple) => {
            // drop relation sets the caller is no member of
            const failed = access.authority.failure(tuple, access);
            const isSet =
                tuple.subject.relation !== undefined &&
                tuple.subject.id === tuple.object.id &&
                tuple.subject.type === tuple.object.type &&
                tuple.subject.packageId === tuple.object.packageId;
            if (isSet && failed !== undefined) {
                return [];
            }

            return [
                {
                    path: [...tuple.path],
                    object: tuple.object,
                    subject: tuple.subject,
                    ...(tuple.role === undefined ? {} : { role: tuple.role.id }),
                    ...(failed === undefined ? {} : { failure: failed }),
                },
            ];
        });

        return {
            permission,
            object: target,
            isAllowed: blocked === undefined && Tree.permits(tree, access),
            ...(blocked === undefined ? {} : { gate: blocked }),
            tuples,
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
            access,
            async (each) => (await this.check(snapshot, permission, target, each)).isAllowed,
        );
        throw (
            refused ??
            AccessError.of(
                "PERMISSION_DENIED",
                PermissionReference.forbidden(permission, target, access.context.subject),
                { data: PermissionReference.denial(permission, target, access.context.subject) },
            )
        );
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
        // walk the permission's sources across objects, each permission on each object once
        const related = new Map<string, Map<string, ObjectReference>>();
        const visited = new Set<string>();
        const pending = [{ permission, mapping, row }];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const id = TableMapping.text(next.row, next.mapping.id);
            const visit = `${id} ${next.permission.name}`;
            if (!visited.has(visit)) {
                visited.add(visit);
                for (const source of this.schema.sources(next.permission)) {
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
        source: { readonly permission: string; readonly relation?: string },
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

    /** Cascade a removed subject through the field relations that accept it. */
    async #cascade(transaction: Transaction, subject: Subject): Promise<void> {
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
