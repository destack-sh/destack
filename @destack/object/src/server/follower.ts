import {
    ObjectReference,
    Scope,
    Subject,
    SyncError,
    ObjectTypeReference,
    replica,
    replicaKey,
    replicaPosition,
} from "@destack/sync";
import { type Audience, type Invalidation, Watch } from "@destack/sync/dataflow";
import {
    AccessContext,
    accessGrant,
    Caller,
    type Permission,
    throughRelations,
    decisionTables,
    accessRelationship,
    accessRole,
    accessRolePermission,
    TableMapping,
    principal,
} from "@destack/access";
import { earliest } from "@destack/access/authorizer";
import {
    DatabaseError,
    sql,
    Condition,
    Key,
    type Row,
    type SQL,
    TABLE,
    type Table,
    Change,
    type LogPosition,
} from "@destack/db";
import { type Snapshot, Transaction } from "@destack/db/database";
import { canonicalize, Digest, present } from "@destack/schema";
import { Journal } from "../audit/journal.ts";
import { type ObjectStorage, ObjectType } from "../object/object.ts";
import type { Authorization } from "./authorization.ts";
import { ObjectError } from "../error/error.ts";
import { AccessDigest } from "./digest.ts";
import type { ObjectStore } from "./store.ts";

/** The principals whose stores serve others, which keep rows whole: spaces and machines. */
const SERVING = [principal.space, principal.machine];

/** The next ends of relationships read at once, a few milliseconds of an index range. */
const ENDING_ROWS = 1000;

/** What a guard conceals: whole rows from a store serving others, guarded fields from a caller. */
type Concealment = "rows" | "fields";
/** A follower of a scope's stream: the rows and fields its access gives it. */
/** The audience access decides: a reader's rows of a scope's objects. */
export class Follower implements Audience {
    /** The store serving the objects. */
    readonly #store: ObjectStore;
    /** The scope the stream follows. */
    readonly #scope: string;
    /** The caller following the stream. */
    readonly #caller: AccessContext;
    /** The types whose personal values the stream showed, journaled once each. */
    readonly #revealed = new Set<ObjectType>();
    /** Authorize the follower again, as it resolves access once access changes. */
    readonly #reauthorize: (at?: LogPosition) => Promise<Authorization>;
    /** The caller's access, resolved again once access changes. */
    #authorization: Authorization;
    /** Read the follower's mutation id from a commit's caller and request, absent for others. */
    mutation(caller: string, request: string): string | undefined {
        // expose only this caller's own requests
        if (caller !== Caller.key(this.#caller)) {
            return undefined;
        }

        return Journal.requestKey(request);
    }

    /** Build the log begin key for one of this follower's pending mutation ids. */
    request(id: string): { readonly caller: string; readonly request: string } {
        return {
            caller: Caller.key(this.#caller),
            request: Journal.request(this.#scope, id),
        };
    }

    /** The key of the caller's access inputs. */
    #key: string | undefined;
    /** The digest of the caller's access, by the key it was digested for. */
    #digest: { readonly key: string; readonly value: Promise<Digest> } | undefined;
    /** The earliest time the caller's access changes by itself. */
    #until: number | undefined;
    /** Where the followed objects live. */
    readonly #storage: ObjectStorage;
    /** The durable log position access was decided at, for ephemeral and external objects. */
    #decided: LogPosition | undefined;
    /** Whether the follower has every row by containing the scope, deciding guarded fields. */
    readonly #isContained: boolean;
    /** What the guard conceals from the reader: whole rows, or guarded fields. */
    readonly #concealment: Concealment;
    /** The scopes below the followed one whose access decided rows. */
    readonly #below = new Set<string>();
    /** The scopes an outside follower replicates via, with the rows deciding its replication. */
    readonly #via: readonly Relay[];

    /** Serve a caller of a scope with resolved access. */
    private constructor(
        store: ObjectStore,
        scope: string,
        caller: AccessContext,
        reauthorize: (at?: LogPosition) => Promise<Authorization>,
        authorization: Authorization,
        storage: ObjectStorage,
        decided: LogPosition | undefined,
        isContained: boolean,
        via: readonly Relay[],
        concealment: Concealment,
    ) {
        // set the inputs and watch access
        this.#store = store;
        this.#scope = scope;
        this.#caller = caller;
        this.#reauthorize = reauthorize;
        this.#authorization = authorization;
        this.#until = authorization.access.until;
        this.#storage = storage;
        this.#decided = decided;
        this.#isContained = isContained;
        this.#via = via;
        this.#concealment = concealment;
    }

    /** Resolve a reader's access to a scope's objects: a remote caller or a replica's principal. */
    static async of(
        store: ObjectStore,
        scope: string,
        reader: AccessContext,
        options: {
            readonly storage?: ObjectStorage;
            readonly isContained?: boolean;
            readonly within?: readonly ObjectReference[];
            readonly via?: readonly string[];
            /** The signal stopping the wait for live access replicas, such as a stream's. */
            readonly signal?: AbortSignal;
        } = {},
    ): Promise<Follower> {
        // decide ephemeral and external objects at the durable position
        const storage = options.storage ?? "durable";
        const isContained = options.isContained ?? false;
        const decided = storage === "durable" ? undefined : await store.database.log.position();

        // read the scopes a follower replicates chains via
        const via =
            options.via === undefined
                ? []
                : await Follower.#relays(store, options.via, reader, options.within);

        // authorize the reader now as a principal, a contained caller or a remote caller this store serves
        const reauthorize = async (at?: LogPosition) => {
            // decide at the current time, by the access at the position
            const current: AccessContext = { ...reader, now: store.clock.now() };
            const stopping = {
                ...(options.signal === undefined ? {} : { signal: options.signal }),
                ...(at === undefined ? {} : { at }),
            };
            const authorization = await (!AccessContext.isRemote(current)
                ? store.authorize(Transaction.reading(store.database), scope, current, {
                      within: options.within ?? [],
                      ...stopping,
                  })
                : isContained
                  ? store.authorize(Transaction.reading(store.database), scope, current, stopping)
                  : store.authorizeHere(
                        Transaction.reading(store.database),
                        scope,
                        current,
                        stopping,
                    ));

            // require the follower to replicate the scopes it replicates chains via
            await Promise.all(via.map((relay) => relay.require()));

            return authorization.hold();
        };

        return new Follower(
            store,
            scope,
            reader,
            reauthorize,
            await reauthorize(),
            storage,
            decided,
            isContained,
            via,
            SERVING.some((kind) => kind.is(reader.subject)) ? "rows" : "fields",
        );
    }

    /** Decide rows by a fixed authorization, such as a call's over its own view. */
    static async bound(
        store: ObjectStore,
        scope: string,
        authorization: Authorization,
        storage: ObjectStorage,
    ): Promise<Follower> {
        // decide ephemeral and external objects at the durable position
        const decided = storage === "durable" ? undefined : await store.database.log.position();

        return new Follower(
            store,
            scope,
            authorization.context(),
            async () => authorization,
            authorization,
            storage,
            decided,
            false,
            [],
            "fields",
        );
    }

    /** Read the rows deciding whether a follower may replicate its via scopes. */
    static async #relays(
        store: ObjectStore,
        via: readonly string[],
        reader: AccessContext,
        within: readonly ObjectReference[] | undefined,
    ): Promise<Relay[]> {
        // read the scopes' chains at once
        const chains = await Scope.chains(store.database.snapshot(), via);

        return via.map((id) => {
            // refuse an unknown scope
            const links = chains.get(id);
            if (links === undefined) {
                throw SyncError.of("SCOPE_NOT_FOUND", `scope '${id}' not found`);
            }
            const [{ object: scope }] = links;

            // watch the scope's row where this database maps its type, and the access rows of its chain
            const mapping = store.authorizer.schema.mapping(scope);
            const local: Watch[] =
                mapping === undefined
                    ? []
                    : [Watch.of(mapping.table, [scope.scope], { [mapping.id]: id })];
            const chain = links.map((link) => link.object.id);

            return {
                scope: id,
                watches: [...local, ...store.authorizer.chain.watch(chain)],
                require: () => store.source.requireReplicateVia(id, reader, within),
            };
        });
    }

    /** The scope's object, absent for a scope the database does not know. */
    get scope(): ObjectReference | undefined {
        return this.#authorization.access.scopes[0];
    }

    /** Match the rows that `visible` may keep, or those of them that it keeps for sure. */
    async candidates(
        table: Table,
        extent: "some" | "all",
        permission?: string,
        scopes?: "every" | readonly string[],
    ): Promise<"all" | SQL> {
        // leave replica records to their queries and unlisted tables empty
        const listing = this.#listing(table, permission);
        if (listing === "query") {
            return "all";
        } else if (listing === "none") {
            return sql`false`;
        }
        // decide each row at its home in another scope, or published here
        else if (
            this.#isElsewhere(listing.object) ||
            this.#authorization.isTarget(listing.object)
        ) {
            return extent === "all" ? sql`false` : "all";
        }

        // match the candidates of the query's permission
        const { object, permission: listed, required } = listing;

        return await this.#authorization.candidates(object, listed, extent, required, scopes);
    }

    /** Refuse a query of a type whose `list` the caller's grant does not give. */
    requireListed(table: Table): void {
        const refusal = this.refusal(table);
        if (refusal !== undefined) {
            throw refusal;
        }
    }

    /** Read the grant's refusal to list a table's type, none when it allows it. */
    refusal(table: Table): Error | undefined {
        // allow unlisted tables and grantable listings
        const listing = this.#listing(table);
        const access = this.#authorization.access;
        if (listing === "query" || listing === "none" || access.isGrantable(listing.permission)) {
            return undefined;
        }

        // refuse the listing as outside the grant
        const grant = present(access.context.grants.at(-1), "the grant of a limited caller");
        const scope = this.#scope;

        return ObjectError.of(
            "GRANT_DENIED",
            `'${listing.permission.name}' on ${listing.object.name} in '${scope}' is forbidden: outside grant '${grant}'`,
            {
                data: { permission: listing.permission, scope, objectId: null, grant },
            },
        );
    }

    /** Match exactly the rows the caller may list, for reads of related rows. */
    async readable(
        table: Table,
        permission?: string,
        scopes?: "every" | readonly string[],
        where?: Condition,
    ): Promise<SQL> {
        // leave replica records to their queries and unlisted tables empty
        const listing = this.#listing(table, permission);
        if (listing === "query") {
            return sql`true`;
        } else if (listing === "none") {
            return sql`false`;
        }
        // refuse related rows at their home in other scopes, which each scope's chain decides apart
        else if (this.#isElsewhere(listing.object)) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `table '${table[TABLE].name}' is invalid: relations cannot read its rows, as their scopes decide them apart`,
            );
        }

        // match the rows the caller holds the query's permission on
        return this.#authorization.readable(
            listing.object,
            listing.permission,
            listing.required,
            scopes,
            where,
        );
    }

    /** Report whether a type's rows live at their home in other scopes than the followed one. */
    #isElsewhere(object: ObjectType): boolean {
        return (
            object.storage === "durable" &&
            object.propagated === undefined &&
            !this.#store.database.replicates(object.table) &&
            !this.#authorization.isHomeOf(object)
        );
    }

    /** The name of the caller's access inputs and resolved access, apart from time. */
    get key(): string {
        const access = this.#authorization.access;
        this.#key ??= canonicalize({
            scope: this.#scope,
            context: { ...access.context, request: null, now: null },
            isContained: this.#isContained,
            via: this.#via.map((relay) => relay.scope),
            permissions: access.permissions ?? null,
            roles: access.roleKey,
            subjects: access.authority.subjects.map((subject) => Subject.key(subject)).toSorted(),
            chain: access.chainKey,
            decided: this.#decided?.sequence ?? null,
            concealment: this.#concealment,
        });

        return this.#key;
    }

    /** Digest what decides the caller's rows: scope, caller, roles, subjects and chain. */
    digest(): Promise<Digest> {
        // answer the digest until the access changes
        const { key } = this;
        if (this.#digest?.key === key) {
            return this.#digest.value;
        }

        // canonicalize the caller's access as the rows are decided by it
        const access = this.#authorization.access;
        const { actors, groups, grants, linkSecrets } = access.context;
        const decided = canonicalize({
            scope: this.#scope,
            caller: {
                subject: access.context.subject,
                actors,
                groups,
                grants,
                linkSecrets,
            },
            permissions: access.permissions ?? null,
            roles: access.roleKey,
            subjects: access.authority.subjects.map((subject) => Subject.key(subject)).toSorted(),
            chain: access.chainKey,
        });

        // digest it once for this access
        const value = Digest.of(decided, this.#store.environment.crypto);
        this.#digest = { key, value };

        return value;
    }

    /** Read the access deciding the caller's rows now: the caller's own and the types' rules. */
    async access(): Promise<AccessDigest> {
        const rules = await this.#store.authorizer.schema.rules(this.#store.environment.crypto);

        return new AccessDigest(await this.digest(), rules);
    }

    /** Decide which rows the caller may list, under a query's permission too. */
    async visible(
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
        permission?: string,
    ): Promise<ReadonlySet<number>> {
        // show every row left to its query
        const listing = this.#listing(table, permission);
        if (listing === "query") {
            return new Set(rows.keys());
        }
        // show no rows of a type without a listing
        else if (listing === "none") {
            return new Set();
        }
        // filter the listed rows the caller has the query's permission on
        const filtered = await this.#authorization.filter(
            listing.object,
            listing.permission,
            rows,
            {
                scope: this.#scope,
                snapshot: this.#snapshot(position),
                ...(listing.required === undefined ? {} : { required: listing.required }),
            },
        );
        this.#until = earliest([this.#until, filtered.until]);

        // watch the access of the scopes below that decided rows
        for (const scope of filtered.below) {
            this.#below.add(scope);
        }

        // answer the positions of the rows left
        const shown = new Set<Row>(filtered.rows);

        return new Set(rows.flatMap((row, index) => (shown.has(row) ? [index] : [])));
    }

    /** List an object type's guarded fields, but those a query's permission reads. */
    concealable(table: Table, permission?: string): readonly string[] {
        return this.#store.index.concealable(table, permission);
    }

    /** List the permissions guarding some columns of an object type. */
    guards(table: Table, columns: readonly string[]): readonly string[] {
        return this.#store.index.guards(table, columns);
    }

    /** List the guarded columns the caller may not read on each row. */
    async conceals(
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
    ): Promise<readonly (readonly string[])[]> {
        // conceal nothing of the rows left to their query, or of another table's rows a follower has by containment
        const listing = this.#isContained ? this.#store.index.get(table) : this.#listing(table);
        if (listing === "query" || listing === "none" || listing === undefined) {
            return rows.map(() => []);
        }
        const object = "object" in listing ? listing.object : listing;

        // conceal unreadable fields
        const concealed = await this.#authorization.concealed(
            object,
            rows,
            this.#snapshot(position),
        );
        this.#until = earliest([this.#until, concealed.until]);

        // journal the first personal values a remote caller's stream of the type shows
        const isFirst = !this.#revealed.has(object) && AccessContext.isRemote(this.#caller);
        if (isFirst && object.reveals(rows, concealed.hidden)) {
            this.#revealed.add(object);
            await this.#store.recordReveal({
                scope: this.#scope,
                caller: this.#caller,
                object,
                operation: "sync",
            });
        }

        // leave out texts, whose chunks are rows of their own
        const { columns } = table[TABLE];

        return concealed.hidden.map((names) =>
            names.filter((name) => Object.hasOwn(columns, name)),
        );
    }

    /** Read the earliest time the caller's access changes by itself. */
    async until(): Promise<number | undefined> {
        return this.#until;
    }

    /** Read the first end of a relationship that may alter the caller's access after a position. */
    async next(after: LogPosition): Promise<number | undefined> {
        // start at the position's time, or at the first end for another storage's log
        const { log } = this.#store.database;
        const since = this.#storage === "durable" ? ((await log.time(after)) ?? 0) : 0;

        // read the next ends as of the position, as the log has every change since
        const ending = await log
            .at(this.#decided ?? after)
            .read(accessRelationship)
            .findMany({
                where: { expiresAt: { gt: since } },
                orderBy: { expiresAt: "asc" },
                limit: ENDING_ROWS,
            });

        // take the first one of the caller, else the last one read when more follow
        const related = ending.find((row) =>
            this.#isRelatedBy(row.subject, row.relation, row.object),
        );
        const next = related ?? (ending.length < ENDING_ROWS ? undefined : ending.at(-1));

        return next?.expiresAt ?? undefined;
    }

    /** Resolve the caller's access again, at a position of the log when given. */
    async refresh(position?: LogPosition): Promise<void> {
        await this.#authorize(position);
    }

    /** Copy the follower with the access it decides by, to refresh apart. */
    fork(): Follower {
        const fork = new Follower(
            this.#store,
            this.#scope,
            this.#caller,
            this.#reauthorize,
            this.#authorization,
            this.#storage,
            this.#decided,
            this.#isContained,
            this.#via,
            this.#concealment,
        );
        fork.#digest = this.#digest;

        return fork;
    }

    /** Read what some changes invalidate: the access, every row, or some rows. */
    async invalidates(changes: readonly Change[]): Promise<Invalidation> {
        // sort the changes by what they invalidate, logging why a change decides every row
        const access: Change[] = [];
        const all: Change[] = [];
        for (const change of changes) {
            const reason = this.#invalidation(change);
            if (reason === "access") {
                access.push(change);
            } else if (reason !== "none") {
                this.#store.instruments.log.debug("destack.follower.invalidated", {
                    "destack.follower.reason": reason,
                    "destack.follower.table": change.table[TABLE].sqlName,
                });
                all.push(change);
            }
        }

        // collect scopes created in this batch, which have no pre-existing rows
        const createdScopes = new Set(
            changes.flatMap((change) => {
                const after =
                    change.table === Scope.table && change.operation === "insert"
                        ? Change.after(change)
                        : null;

                return after === null ? [] : [Follower.#identifier(after, "scope")];
            }),
        );

        // find the other rows from every change's objects and scopes at once
        const seeds = changes.flatMap((change) => this.#seed(change) ?? []);
        const included = this.#included(changes);
        const rows =
            seeds.length === 0 && included.size === 0
                ? undefined
                : this.#rows(
                      {
                          objects: seeds.flatMap((seed) => seed.objects),
                          keys: seeds.flatMap((seed) => seed.keys),
                          scopes: seeds
                              .flatMap((seed) => seed.scopes)
                              .filter((scope) => !createdScopes.has(scope)),
                      },
                      included,
                  );

        return { access, all, rows };
    }

    /** Read what a change invalidates, and why a change decides every row. */
    #invalidation(change: Change): "access" | "none" | "storage" | "unmapped" | "decision" {
        // refresh the access on a change to a via scope's chain
        if (this.#isRelayed(change)) {
            return "access";
        }
        // ignore a change outside the follower's access
        else if (!this.#isConcerned(change)) {
            return "none";
        }
        // decide every row on a change of the grant bounding the caller's actors
        else if (change.table === accessGrant) {
            return "decision";
        }
        // decide every row on an access change, for another storage
        else if (this.#storage !== "durable") {
            return decisionTables.includes(change.table) ? "storage" : "none";
        }
        // decide every row on a relationship of an unserved type
        else if (change.table === accessRelationship) {
            return this.#related(change) === undefined ? "unmapped" : "none";
        }
        // decide every row on a role or grant change
        else {
            return decisionTables.includes(change.table) && change.table !== Scope.table
                ? "decision"
                : "none";
        }
    }

    /** List the objects and scopes a change starts from, absent when it alters no other rows. */
    #seed(change: Change): Related | undefined {
        // find none on a change the follower's access ignores, or of another storage, which redecides
        if (this.#isRelayed(change) || !this.#isConcerned(change) || this.#storage !== "durable") {
            return undefined;
        }
        // find a relationship's objects, the objects granting their sets, and what reads through them
        else if (change.table === accessRelationship) {
            return this.#related(change);
        }
        // new scopes have no rows yet
        else if (change.table === Scope.table && change.operation === "insert") {
            return undefined;
        }
        // find a changed scope's object, what reads through it and the rows within it
        else if (change.table === Scope.table) {
            const rows = [Change.before(change), Change.after(change)].filter(
                (row) => row !== null,
            );
            const scopes = rows.map((row) => Follower.#identifier(row, "scope"));

            // take the scope's object where its type maps here, leaving out the universe's
            const objects = rows.flatMap((row) => {
                const type = { packageId: row["packageId"], type: row["type"] };
                const mapping = this.#store.authorizer.schema.mapping(
                    ObjectTypeReference.parse(type),
                );

                return mapping === undefined
                    ? []
                    : [
                          {
                              table: mapping.table,
                              column: mapping.id,
                              id: Follower.#identifier(row, "scope"),
                          },
                      ];
            });

            return { objects, keys: [], scopes };
        }

        // find a row whose access changed, as by a move or a private access, and what reads through it
        const mapping = this.#store.index.get(change.table)?.mapping;
        const isAccess =
            mapping !== undefined &&
            change.operation === "update" &&
            TableMapping.accessColumns(mapping).some(
                (column) => change.before[column] !== change.after[column],
            );

        return isAccess
            ? {
                  objects: [
                      {
                          table: change.table,
                          column: mapping.id,
                          id: Follower.#identifier(change.after, mapping.id),
                      },
                  ],
                  keys: [],
                  scopes: [],
              }
            : undefined;
    }

    /** Report whether a change only decides the follower's via scopes, which replicate it again. */
    #isRelayed(change: Change): boolean {
        const isVia = this.#via.some((relay) => Watch.matches(relay.watches, change));

        return isVia && !Watch.matches(this.#deciding(), change);
    }

    /** Report whether a change may alter the follower's access, unlike another identity's role. */
    #isConcerned(change: Change): boolean {
        const isRole = change.table === accessRole || change.table === accessRolePermission;
        if (isRole) {
            return this.#hasRole(change);
        } else if (change.table === accessRelationship) {
            return this.#isRelated(change);
        } else if (change.table === accessGrant) {
            return this.#isActing(change);
        } else {
            return true;
        }
    }

    /** List a relationship's objects, their keys and scope objects, none for an unserved type. */
    #related(change: Change): Related | undefined {
        // collect each image's object
        const objects: ObjectRow[] = [];
        const keys: string[] = [];
        const scopes: string[] = [];
        for (const row of [Change.before(change), Change.after(change)]) {
            if (row === null) {
                continue;
            }

            // leave a relationship of a type not served here
            const mapping = this.#mapping(row);
            if (mapping === undefined) {
                return undefined;
            }

            // take the object and its key, and a scope object's id
            const id = Follower.#identifier(row, "objectId");
            objects.push({ table: mapping.table, column: mapping.id, id });
            keys.push(Follower.#identifier(row, "objectKey"));
            if (mapping.policy.definition.scope === true) {
                scopes.push(id);
            }
        }

        return { objects, keys, scopes };
    }

    /** Match the rows whose replica keys some changes write or delete without the rows. */
    #included(changes: readonly Change[]): Map<Table, Condition> {
        // take the changes of keys, as most changes have none
        const keyed = changes.filter((change) => change.table === replicaKey);
        if (keyed.length === 0) {
            return new Map();
        }

        // leave out the rows that change too, which are decided by their own change
        const tables = new Map(
            this.#store.durable.map(({ table }) => [table[TABLE].sqlName, table] as const),
        );
        const changed = new Set(changes.map((change) => Key.name(change.table, change.key)));
        const found = new Map<Table, Set<string>>();
        for (const change of keyed) {
            const row = Change.after(change) ?? Change.before(change);
            const table = row === null ? undefined : tables.get(Follower.#identifier(row, "table"));
            const name = row === null ? undefined : Follower.#identifier(row, "key");
            if (table !== undefined && name !== undefined && !changed.has(name)) {
                const ids = found.get(table) ?? new Set();
                found.set(table, ids.add(Follower.#identifier(Key.parse(table, name), "id")));
            }
        }

        return new Map([...found].map(([table, ids]) => [table, { id: { in: [...ids] } }]));
    }

    /** Find some objects, the objects granting their sets, and the rows reading through them. */
    #rows(
        related: Related,
        included: ReadonlyMap<Table, Condition>,
    ): (snapshots: readonly Snapshot[]) => Promise<ReadonlyMap<Table, Condition>> {
        return async (snapshots) => {
            // add the objects granting the related objects' sets
            const granting = await this.#granting(snapshots, related.keys);
            const objects = [...related.objects, ...granting.objects];
            const scopes = [...related.scopes, ...granting.scopes];

            // read their rows, what reads through them, and the rows within the scopes
            return Condition.union([
                included,
                await this.#dependents(snapshots, objects),
                await this.#scopedRows(snapshots, scopes),
            ]);
        };
    }

    /** Find the served objects granting some objects' sets, transitively, at some snapshots. */
    async #granting(snapshots: readonly Snapshot[], keys: readonly string[]): Promise<Related> {
        // walk the relationships whose subject is a found object's set until none is new
        const objects: ObjectRow[] = [];
        const scopes: string[] = [];
        const found = new Set(keys);
        let frontier = [...found];
        while (frontier.length > 0) {
            const tuples = frontier.map((key) => [key]);
            const read = await Promise.all(
                snapshots.map((snapshot) =>
                    snapshot.select(accessRelationship, ["subjectSetKey"], tuples),
                ),
            );
            const rows = new Map(
                read
                    .flat()
                    .map((row) => [Follower.#identifier(row, "objectKey"), row] as const)
                    .filter(([key]) => !found.has(key)),
            );
            frontier = [...rows.keys()];
            for (const key of frontier) {
                found.add(key);
            }

            // take each granting object served here, and a scope object's id
            for (const row of rows.values()) {
                const mapping = this.#mapping(row);
                const id = Follower.#identifier(row, "objectId");
                if (mapping !== undefined) {
                    objects.push({ table: mapping.table, column: mapping.id, id });
                }
                if (mapping?.policy.definition.scope === true) {
                    scopes.push(id);
                }
            }
        }

        return { objects, keys: [...found], scopes };
    }

    /** Read the mapping of a relationship's object type, absent for a type not served here. */
    #mapping(row: Row): TableMapping | undefined {
        const type = { packageId: row["objectPackageId"], type: row["objectType"] };

        return this.#store.authorizer.schema.mapping(ObjectTypeReference.parse(type));
    }

    /** Read the rows within some scopes and the scopes below them, at some snapshots. */
    async #scopedRows(
        snapshots: readonly Snapshot[],
        scopes: readonly string[],
    ): Promise<Map<Table, Condition>> {
        // walk the scopes below them by parent until none is new
        const found = new Set(scopes);
        let frontier = [...found];
        while (frontier.length > 0) {
            const tuples = frontier.map((scope) => [scope]);
            const read = await Promise.all(
                snapshots.map((snapshot) => snapshot.select(Scope.table, ["parent"], tuples)),
            );
            frontier = [
                ...new Set(read.flat().map((row) => Follower.#identifier(row, "scope"))),
            ].filter((scope) => !found.has(scope));
            for (const scope of frontier) {
                found.add(scope);
            }
        }

        // take every durable row in those scopes
        return found.size === 0
            ? new Map()
            : new Map(
                  this.#store.durable.map((object) => [
                      object.table,
                      { scope: { in: [...found] } },
                  ]),
              );
    }

    /** Read some objects' rows and every row reading its access through them, at some snapshots. */
    async #dependents(
        snapshots: readonly Snapshot[],
        objects: readonly ObjectRow[],
    ): Promise<Map<Table, Condition>> {
        // list the durable tables' identifier columns a permission reads through
        const durable = new Set(this.#store.durable.map((object) => object.table));
        const followed = this.#store.authorizer.schema
            .mappings()
            .filter((mapping) => durable.has(mapping.table))
            .flatMap((mapping) => {
                const relations = throughRelations(
                    Object.values(mapping.policy.definition.permissions),
                );

                return Object.entries(mapping.relations).flatMap(([relation, field]) =>
                    field.key === undefined && relations.has(relation)
                        ? [
                              {
                                  table: mapping.table,
                                  column: mapping.id,
                                  reference: field.column,
                                  subjects: this.#subjectTables(mapping, relation),
                              },
                          ]
                        : [],
                );
            });

        // walk the rows reading through the found ones until none is new
        const found = new Map<Table, { readonly column: string; readonly ids: Set<string> }>();
        const isFound = (object: ObjectRow) => found.get(object.table)?.ids.has(object.id) === true;
        const add = ({ table, column, id }: ObjectRow) => {
            // refuse a second identifier column for one table
            const known = found.get(table);
            if (known !== undefined && known.column !== column) {
                throw new TypeError(
                    `table '${table[TABLE].name}' is invalid: identified by both '${known.column}' and '${column}'`,
                );
            }
            found.set(table, { column, ids: (known?.ids ?? new Set()).add(id) });
        };
        objects.forEach(add);
        let frontier = [...objects];
        while (frontier.length > 0) {
            const next: ObjectRow[] = [];
            for (const { table, column, reference, subjects } of followed) {
                // read only the columns that may refer to a found object's type
                const referred = frontier.filter(
                    (object) => subjects === undefined || subjects.has(object.table),
                );
                if (referred.length === 0) {
                    continue;
                }
                const tuples = referred.map((object) => [object.id]);
                const read = await Promise.all(
                    snapshots.map((snapshot) => snapshot.select(table, [reference], tuples)),
                );
                for (const row of read.flat()) {
                    const object = { table, column, id: Follower.#identifier(row, column) };
                    if (!isFound(object)) {
                        add(object);
                        next.push(object);
                    }
                }
            }
            frontier = next;
        }

        return new Map(
            [...found].map(([table, { column, ids }]) => [table, { [column]: { in: [...ids] } }]),
        );
    }

    /** List the tables of a relation's subject types, absent when any object may be one. */
    #subjectTables(mapping: TableMapping, relation: string): ReadonlySet<Table> | undefined {
        // take any table for an open relation or a subject type not served here
        const description = mapping.policy.definition.relations[relation];
        const schema = this.#store.authorizer.schema;
        const tables = (description?.subjects ?? []).map(
            (subject) =>
                schema.mapping(
                    ObjectTypeReference.parse({ packageId: subject.packageId, type: subject.type }),
                )?.table,
        );
        const isAny =
            description === undefined ||
            description.open === true ||
            tables.some((table) => table === undefined);

        return isAny ? undefined : new Set(tables.filter((table) => table !== undefined));
    }

    /** Read an identifier column of a row, refusing another value. */
    static #identifier(row: Row, column: string): string {
        const value = row[column];
        if (typeof value !== "string") {
            throw new TypeError(`column ${column} holds no identifier`);
        }

        return value;
    }

    /** Decide whether a role or role permission change is of a role the caller has. */
    #hasRole(change: Change): boolean {
        const column = change.table === accessRole ? "id" : "roleId";
        const roles = new Set(
            [Change.before(change), Change.after(change)].map((row) => row?.[column]),
        );

        return this.#authorization.access.bindings.some((binding) => roles.has(binding.roleId));
    }

    /** Decide whether a grant change bounds an actor the caller acts through. */
    #isActing(change: Change): boolean {
        const { actors } = this.#authorization.access.context;

        return [Change.before(change), Change.after(change)].some(
            (row) =>
                row?.["delegation"] === "actors" &&
                actors.some((actor) => actor.id === row["delegateId"]),
        );
    }

    /** Decide whether a relationship change may change the caller's access. */
    #isRelated(change: Change): boolean {
        return [Change.before(change), Change.after(change)].some((row) => {
            // read the subject of each image
            if (row === null) {
                return false;
            }
            const relation = row["subjectRelation"];
            const subject = Subject.parse({
                packageId: row["subjectPackageId"],
                type: row["subjectType"],
                scope: row["subjectScope"],
                id: row["subjectId"],
                ...(relation === null ? {} : { relation }),
            });

            // decide by the subject, the relation and the object's type
            const type = ObjectTypeReference.parse({
                packageId: row["objectPackageId"],
                type: row["objectType"],
            });

            return this.#isRelatedBy(subject, row["relation"], type);
        });
    }

    /** Decide whether a relationship to a subject on an object of a type may alter the access. */
    #isRelatedBy(subject: Subject, via: unknown, type: ObjectTypeReference): boolean {
        // take every subject set, the caller's identities and arrows, as one run may add the caller
        return (
            subject.relation !== undefined ||
            this.#authorization.access.authority.matches(subject) ||
            (typeof via === "string" && this.#authorization.authorizer.schema.isArrow(type, via))
        );
    }

    /** Resolve the caller's access again and reset derived state. */
    async #authorize(position?: LogPosition): Promise<void> {
        // authorize again and reset, as of now where the position is of another storage's log
        const at = this.#storage === "durable" ? position : undefined;
        this.#authorization = await this.#reauthorize(at);
        this.#key = undefined;
        this.#until = this.#authorization.access.until;
        if (this.#storage !== "durable") {
            this.#decided = await this.#store.database.log.position();
        }
    }

    /** List the rows whose changes decide visibility. */
    watches(tables?: ReadonlySet<Table>): Watch[] {
        return [...this.#deciding(tables), ...this.#via.flatMap((relay) => relay.watches)];
    }

    /** List the rows deciding what the caller lists: access, mapped rows and replicas' keys. */
    #deciding(tables?: Iterable<Table>): Watch[] {
        // watch nothing for another storage, which decides as of one position
        if (this.#storage !== "durable") {
            return [];
        }

        // watch the chain's access and mapped tables
        const { authorizer } = this.#store;
        const access = authorizer.chain.watch(
            [...this.chain, ...this.#below],
            this.#authorization.access.authority.subjects,
        );
        const mappedTables =
            tables === undefined
                ? authorizer.schema.mappedTables
                : authorizer.schema.dependencyTables(tables);
        const mapped = mappedTables.map((table): Watch => ({ table, scopes: "every" }));

        // watch the replicas' keys of the followed tables
        const followed = [...(tables ?? this.#store.durable.map((object) => object.table))];
        const keys = Watch.of(replicaKey, "every", {
            table: { in: followed.map((table) => table[TABLE].sqlName) },
        });

        return [...access, ...mapped, keys];
    }

    /** The caller's access, resolved again once access changes. */
    get authorization(): Authorization {
        return this.#authorization;
    }

    /** The scope and the scopes containing it, nearest first. */
    get chain(): string[] {
        return this.#authorization.chain;
    }

    /** Read the listing permission of a table's rows, and a query's permission on them. */
    #listing(
        table: Table,
        permission?: string,
    ):
        | {
              readonly object: ObjectType;
              readonly permission: Permission;
              readonly required: Permission | undefined;
          }
        | "query"
        | "none" {
        // leave replica records and contained rows to their owners
        if (this.#isContained || table === replica || table === replicaPosition) {
            return "query";
        }

        // refuse a table no served type stores
        const object = this.#store.index.get(table);
        if (object === undefined) {
            throw new TypeError(`object type of table '${table[TABLE].name}' not found`);
        }
        // answer no rows of a type without a listing
        else if (object.listing === undefined) {
            return "none";
        }

        // read the query's permission
        const required = permission === undefined ? undefined : object.permission(permission);

        // list a guarded type under its guard for a store serving others, which keeps rows whole
        const listing =
            object.guard === undefined || this.#concealment === "fields"
                ? object.listing
                : object.permission(object.guard.read);

        return { object, permission: listing, required };
    }

    /** Read the database as of the position that decides, else as of the page's. */
    #snapshot(position: LogPosition): Snapshot {
        return this.#store.database.log.at(this.#decided ?? position);
    }
}

/** A scope an outside follower replicates its chain via, replicated at every decision. */
interface Relay {
    /** The scope. */
    readonly scope: string;
    /** The scope's row and the access rows of its chain, whose changes decide again. */
    readonly watches: readonly Watch[];
    /** Require the follower to replicate the scope. */
    readonly require: () => Promise<void>;
}

/** An object's row: its table, its identifier column and its identifier. */
interface ObjectRow {
    /** The object's table. */
    readonly table: Table;
    /** The identifier column of the object's type mapping. */
    readonly column: string;
    /** The object's identifier. */
    readonly id: string;
}

/** The served objects a change starts from, their keys, and the scope objects among them. */
interface Related {
    /** The objects, by table and identifier. */
    readonly objects: readonly ObjectRow[];
    /** The objects' keys, which subject sets name. */
    readonly keys: readonly string[];
    /** The identifiers of the scope objects among them. */
    readonly scopes: readonly string[];
}
