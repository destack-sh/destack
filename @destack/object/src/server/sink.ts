import { Failure } from "@destack/error";
import { Suspendable, suspendable } from "../trait/suspendable.ts";
import type { ChainOptions } from "@destack/access/authorizer";
import { CHAIN_PUBLICATION } from "@destack/access";
import { TelemetryScope } from "@destack/telemetry";
import { Scope, type ObjectTypeReference } from "@destack/sync";
import {
    asc,
    eq,
    inArray,
    isNotNull,
    Key,
    lte,
    now,
    sql,
    TABLE,
    type Table,
    type Change,
} from "@destack/db";
import {
    type Cursor,
    type DatabaseConnection,
    type Controller,
    type Following,
    ReadSet,
    type Snapshot,
} from "@destack/db/database";
import { canonicalize, Digest, JsonValue, schema, present } from "@destack/schema";
import { ObjectQueryInput } from "../replica/replica.ts";
import * as sync from "@destack/sync";
import * as dataflow from "@destack/sync/dataflow";
import {
    Notify,
    Outage,
    OUTAGE_WAIT,
    TaskGroup,
    abortable,
    waitAborted,
    type Network,
} from "@destack/environment";
import { Observable } from "../client/observable.ts";
import type { ObjectStore, Subscriber } from "./store.ts";
import { replicaRequest } from "../replica/request.ts";
import { ObjectConnectionState, ObjectRemote } from "../replica/remote.ts";
import { shapeFollower } from "../replica/follower.ts";

/** The cursor deciding the replicas a store follows, whose checkpoint each decision moves. */
const SUBSCRIPTIONS_CURSOR = "destack.replica.request";

/** How each change moves the count of replicated rows. */
const ROW_DELTAS = { insert: 1, update: 0, delete: -1 } as const;

/** The cursor keeping the replicated rows within the store's budget. */
const BUDGET_CURSOR = "destack.replica.budget";

/** One requested replica as its row stores it. */
type ReplicaRequest = typeof replicaRequest.$inferSelect;

/** The replicas a store follows: what its subscriber asks for, followed and dropped by key. */
export class ObjectSink {
    /** The store whose database stores the replicas. */
    readonly store: ObjectStore;
    /** The replicated rows at a log sequence, absent before the first count. */
    #counted: { readonly sequence: number; readonly rows: number } | undefined;
    /** The keys the budget evicted in this process, which a listing must start after. */
    #evictions = 0;
    /** The last listing of the requests: its log position, catalog version, reads and evictions. */
    #listing:
        | {
              readonly sequence: number;
              readonly version: string;
              readonly reads: ReadSet;
              readonly evictions: number;
          }
        | undefined;
    /** Replicated tables per scope, valid while the subscription tables' commit versions match. */
    #tablesByScope:
        | { readonly stamp: string; readonly scopes: Map<string, ReadonlySet<Table>> }
        | undefined;
    /** Active replica of each followed request, keyed by name and scope, dropped on unfollow. */
    readonly #active = new Map<
        string,
        {
            subscription: sync.SubscriptionRecord;
            replica: dataflow.Replica;
            version: string;
        }
    >();
    /** Digests of unchanged replica requests, keyed by replica key and canonical payload. */
    readonly #digests = new Map<string, { readonly canonical: string; readonly digest: Digest }>();
    /** The replicas whose follow failed for good or by a fault, by key, until a later query. */
    readonly #refused = new Map<string, { readonly name: string; readonly scope: string }>();
    /** The failures of each retried follow, by request key. */
    readonly #outages = new Map<string, Outage>();
    /** The lasting failure of each retried follow, by request key. */
    readonly failing = new Observable<
        ReadonlyMap<
            string,
            { readonly replica: sync.SubscriptionRecord; readonly failure: Failure }
        >
    >(new Map());

    /** Follow the replicas a store's subscriber asks for into its database. */
    constructor(store: ObjectStore) {
        this.store = store;
    }

    /** Build a subscription's replica key from its name and scope, shared per replica. */
    static #key(subscription: Pick<sync.Subscription, "name" | "scope">): string {
        return `${subscription.name} ${subscription.scope}`;
    }

    /** Reuse the active replica of a followed subscription when its shape and catalog match. */
    #replica(subscription: sync.SubscriptionRecord): dataflow.Replica {
        const active = this.#active.get(ObjectSink.#key(subscription));
        if (
            active !== undefined &&
            active.version === this.store.version &&
            active.subscription.publication === subscription.publication &&
            JsonValue.equals(active.subscription.parameters, subscription.parameters)
        ) {
            return active.replica;
        }

        return this.store.source.buildReplica(subscription);
    }

    /** Wait until some followed replicas have a watermark. */
    async wait(
        watermark: sync.Watermark,
        replicas: readonly sync.SubscriptionRecord[],
        signal: AbortSignal,
    ): Promise<void> {
        // list the late replicas
        const { database } = this.store;
        const homes = await new sync.ReplicaSet(database).homes(replicas);
        const late = new Set(
            sync.ReplicaSet.late(homes, watermark).map((home) => ObjectSink.#key(home)),
        );

        // request the watermark from each late replica
        const followed = late.size === 0 ? [] : await this.followed();
        const revision = await database.log.position();
        const origin = revision.log;
        const { log, epoch, sequence } = watermark;
        await Promise.all(
            followed
                .filter((entry) => late.has(ObjectSink.#key(entry.subscription)))
                .map((entry) =>
                    entry.publisher.request({
                        ...entry.subscription,
                        revision,
                        origin,
                        waiting: { log, epoch, sequence },
                    }),
                ),
        );

        // wait for the replicas
        const started = this.store.clock.now();
        const waiting = new sync.ReplicaSet(database).waitAt(replicas, watermark, signal);
        await waiting.catch(async (error: unknown) => {
            // rethrow a caller's abort
            const reason: unknown = signal.reason;
            const isTimeout = reason instanceof DOMException && reason.name === "TimeoutError";
            if (signal.aborted && !isTimeout) {
                throw error;
            }

            // read the replica positions at the failure
            const waited = this.store.clock.now() - started;
            const { log: telemetry } = TelemetryScope.of(
                import.meta.destack.package,
                this.store.environment.telemetry,
            );
            const positions = await new sync.ReplicaSet(database).homes(replicas);
            const lateReplicas = sync.ReplicaSet.late(positions, watermark);
            const reported = lateReplicas.length > 0 ? lateReplicas : positions;

            // log when no replicas were checked
            if (reported.length === 0) {
                telemetry.warn("destack.replica.waited", {
                    "destack.replica.count": 0,
                    "destack.watermark.log": log,
                    "destack.watermark.epoch": epoch,
                    "destack.watermark.sequence": sequence,
                    "destack.wait.duration": waited,
                });
            }
            // log each late or mismatched replica with its actual log and sequence
            else {
                for (const { name, scope, home } of reported) {
                    telemetry.warn("destack.replica.waited", {
                        "destack.replica.name": name,
                        "destack.replica.scope": scope,
                        ...(home === undefined
                            ? {}
                            : {
                                  "destack.replica.log": home.log,
                                  "destack.replica.sequence": home.sequence,
                              }),
                        "destack.watermark.log": log,
                        "destack.watermark.epoch": epoch,
                        "destack.watermark.sequence": sequence,
                        "destack.wait.duration": waited,
                    });
                }
            }
            throw error;
        });
    }

    /** Build the cursor listing the requested replicas at each start and as their tables change. */
    cursor(subscriber: Subscriber): Cursor {
        return {
            name: SUBSCRIPTIONS_CURSOR,
            tables: this.#replicaWatches(),
            version: this.store.version,
            take: async () => this.#request(subscriber),
        };
    }

    /** Build the cursor dropping the earliest lapsing key while the rows exceed a budget. */
    budget(rows: number): Cursor {
        // check the limit again when a query closes
        const tables = [...this.#budgeted(), shapeFollower, sync.replicaSubscription];
        const cursor = { name: BUDGET_CURSOR, tables };

        return {
            ...cursor,
            take: async () => {
                // evict past the budget once the replicas follow their requests, then move past the changes
                const { database } = this.store;
                const position = await database.log.position();
                await this.#evict(rows);
                await database.log.advance(cursor, position.sequence, this.store.clock.now());
            },
        };
    }

    /** Record the rows of closed queries as orphans in a store with a limit. */
    #orphanClock(): Pick<dataflow.ApplyOptions, "orphanClock"> {
        const { storage, clock } = this.store;

        return storage === undefined ? {} : { orphanClock: clock };
    }

    /** Delete the rows unused for longest past a budget. */
    async #evict(budget: number): Promise<void> {
        // count once the requests are listed past the last eviction and the replicas follow them, so a dropped key's rows left first
        const { database } = this.store;
        const view = database.snapshot();
        const isListed = this.#listing?.evictions === this.#evictions;
        if (!isListed || !(await this.#isSettled(view))) {
            return;
        }
        const rows = await this.#count();
        if (rows <= budget) {
            return;
        }

        // delete the oldest orphans first
        if (await new sync.ReplicaSet(database).evictOrphans()) {
            return;
        }

        // drop the earliest lapsing key, refusing a budget the open keys exceed
        const [earliest] = await database
            .select()
            .from(shapeFollower)
            .where(isNotNull(shapeFollower.expiresAt))
            .orderBy(asc(shapeFollower.expiresAt))
            .limit(1);
        if (earliest === undefined) {
            throw sync.SyncError.of(
                "CAPACITY_EXHAUSTED",
                `local replica has ${rows} rows, more than ${budget}, for open queries`,
            );
        }
        await database.transaction((transaction) =>
            transaction.delete(shapeFollower).where(Key.match(shapeFollower, earliest)).execute(),
        );
        this.#evictions += 1;
    }

    /** Report whether each followed replica follows its request as it stands. */
    async #isSettled(view: Snapshot): Promise<boolean> {
        const requested = await view.read(replicaRequest).findMany({ where: { action: "follow" } });
        const held = new Map(
            (await sync.ReplicaSet.subscriptions(view, "pull")).map((replica) => [
                ObjectSink.#key(replica),
                canonicalize(replica.parameters),
            ]),
        );

        return requested.every(
            (request) => held.get(request.key) === canonicalize(request.subscription.parameters),
        );
    }

    /** Count the replicated object rows. */
    async #count(): Promise<number> {
        // count on from the last count through the feed or log, recounting once the log dropped its changes
        const { database, feed } = this.store;
        const tables = this.#budgeted();
        if (this.#counted !== undefined) {
            const watches = tables.map((table) => dataflow.Watch.of(table, "every"));
            let { sequence, rows } = this.#counted;
            if (!feed.isChanged(watches, sequence)) {
                return rows;
            }
            let isComplete = true;
            for (let after = sequence; ; after = sequence) {
                const page = await feed.changes(watches, after);
                if (page === undefined) {
                    isComplete = false;
                    break;
                }
                for (const change of page.changes) {
                    rows += ROW_DELTAS[change.operation];
                }
                sequence = Math.max(sequence, page.sequence);
                if (page.sequence <= after) {
                    break;
                }
            }
            if (isComplete) {
                this.#counted = { sequence, rows };

                return rows;
            }
        }

        // count every table at one log position
        this.#counted = await database.transaction(
            async (transaction) => {
                // read the position and the counts together
                const sequence = (await transaction.log.position()).sequence;
                const counts = tables.map((table) => sql`(SELECT count(*) FROM ${table})`);
                const [total] = await transaction.execute(
                    sql`SELECT ${sql.join(counts, sql` + `)} AS rows`,
                    schema.object({
                        rows: schema.union([schema.number(), schema.string(), schema.bigint()]),
                    }),
                );

                return { sequence, rows: Number(present(total, "the replicated row count").rows) };
            },
            { isReadOnly: true },
        );

        return this.#counted.rows;
    }

    /** List the tables whose changes may push the replicas past their budget. */
    #budgeted(): Table[] {
        const replicated = this.store.replicated.filter((object) => object.storage !== "local");

        return [...new Set(replicated.map((object) => object.table))];
    }

    /** List the tables the store follows at a scope, whose replicas confirm their changes. */
    async tables(scope: string): Promise<ReadonlySet<Table>> {
        // reuse the per-scope table set while subscription and scope tables have not committed
        const watched = [
            replicaRequest[TABLE].sqlName,
            shapeFollower[TABLE].sqlName,
            sync.replicaSubscription[TABLE].sqlName,
            sync.replica[TABLE].sqlName,
            Scope.table[TABLE].sqlName,
        ];
        const stamp = this.store.database.cacheVersions(watched)?.join(",");
        if (stamp !== undefined && this.#tablesByScope?.stamp === stamp) {
            const cached = this.#tablesByScope.scopes.get(scope);
            if (cached !== undefined) {
                return cached;
            }
        }

        // read the replicas requested at the scope, and the shapes followed there before their request
        const view = this.store.database.snapshot();
        const requested = await view
            .read(replicaRequest)
            .findMany({ where: { action: "follow", scope } });
        const followers = await view.read(shapeFollower).findMany({ where: { scope } });

        // read the replicas whose chain reads the scope, such as an enclosed room's of its home
        const chained: dataflow.Replica[] = [];
        for (const subscription of await sync.ReplicaSet.subscriptions(view, "pull")) {
            const replica = this.#replica(subscription);
            if ((await replica.chain(this.store.database)).includes(scope)) {
                chained.push(replica);
            }
        }

        // combine the tables and store them under the current commit version stamp
        const result = new Set([
            ...requested.flatMap((request) => this.#replica(request.subscription).tables),
            ...followers.flatMap((row) => this.#followerTables(row.queries)),
            ...chained.flatMap((replica) => replica.tables),
        ]);
        if (stamp !== undefined) {
            const scopes =
                this.#tablesByScope?.stamp === stamp
                    ? this.#tablesByScope.scopes
                    : new Map<string, ReadonlySet<Table>>();
            scopes.set(scope, result);
            this.#tablesByScope = { stamp, scopes };
        }

        return result;
    }

    /** List the tables a follower row's queries read. */
    #followerTables(queries: string): Table[] {
        const parsed = schema.array(ObjectQueryInput).parse(JSON.parse(queries));

        return parsed.flatMap((query) =>
            this.store.followed.objects
                .filter(
                    (object) => object.name === query.object && object.package.id === query.package,
                )
                .map((object) => object.table),
        );
    }

    /** Build the controller removing the shapes' followers once they lapse. */
    lapse(): Controller<typeof shapeFollower> {
        return {
            name: "destack.follow_key.lapse",
            table: shapeFollower,
            when: { expiresAt: { lte: now } },
            by: [],
            reconcile: async () => {
                const { database, clock } = this.store;
                await database.transaction((transaction) =>
                    transaction
                        .delete(shapeFollower)
                        .where(lte(shapeFollower.expiresAt, clock.now()))
                        .execute(),
                );
            },
        };
    }

    /** Build the controller following each requested replica and dropping each unrequested one. */
    controller(subscriber: Subscriber): Controller<typeof replicaRequest> {
        return {
            name: "destack.replica.follow",
            table: replicaRequest,
            when: {},
            concurrency: Infinity,
            follow: async (rows, following) => {
                const initial = present(rows[0], "a requested replica");
                await this.#follow(subscriber, initial, following);
            },
        };
    }

    /** List the replicas the store follows, as their requests stand. */
    async followed(): Promise<
        {
            readonly subscription: sync.SubscriptionRecord;
            readonly publisher: sync.Publisher;
            readonly replica: dataflow.Replica;
        }[]
    > {
        // follow nothing without a subscriber
        const subscriber = this.store.subscriber;
        if (subscriber === undefined) {
            return [];
        }

        // read the followed requests in key order
        const rows = await this.store.database
            .snapshot()
            .read(replicaRequest)
            .findMany({ where: { action: "follow" }, orderBy: { key: "asc" } });

        return rows.map((row) => ({
            subscription: row.subscription,
            publisher: present(
                subscriber.publisher,
                `the publisher of replica ${row.key}`,
            )(present(row.home, `the home of replica ${row.key}`)),
            replica: this.#replica(row.subscription),
        }));
    }

    /** List the replicas the store waits for: its own chain's, each up to the universe. */
    async gates(): Promise<sync.SubscriptionRecord[]> {
        // take the chain replicas of the store's scope, leaving followed shapes, which gate nothing
        const view = this.store.database.snapshot();
        const ancestry = new Set(await this.ancestry(this.store.scope, view));
        const chain = ObjectSink.chainName(this.store.scope);

        return (await this.chains(this.store.scope, view))
            .map(({ subscription }) => subscription)
            .filter(
                (subscription) => subscription.name === chain && ancestry.has(subscription.scope),
            );
    }

    /** List the requested replicas again once a change touches what they read, and move past it. */
    async #request(subscriber: Subscriber): Promise<void> {
        // read the changes since the last listing, listing every key afresh at the first or once the log dropped them
        const { database, version } = this.store;
        const evictions = this.#evictions;
        const position = await database.log.position();
        const changes = await this.#changes(position.sequence, version);

        // list again when a change touches what the last listing read, advancing the checkpoint only then
        const last = this.#listing;
        const touched =
            last === undefined
                ? undefined
                : changes?.filter((change) => last.reads.touches(change));
        if (last !== undefined && touched?.length === 0 && evictions === last.evictions) {
            this.#listing = { ...last, sequence: position.sequence, version };

            return;
        }
        const tables = touched?.map((change) => change.table[TABLE].sqlName) ?? [];
        const attributes = {
            "destack.scope": this.store.scope,
            "destack.replica.reason": this.#reason(version, touched),
            "destack.replica.touched": [...new Set(tables)],
        };
        const checkpoint = {
            cursor: { name: SUBSCRIPTIONS_CURSOR, tables: this.#replicaWatches() },
            sequence: position.sequence,
            expiresAt: this.store.clock.now(),
        };
        const reads = await database.state.scope.span(
            "destack.replica.request.list",
            attributes,
            () => this.#list(subscriber, changes, checkpoint),
        );

        // record the listing once committed
        this.#listing = { sequence: position.sequence, version, reads, evictions };
    }

    /** Tell why the requests list again: first, for a new catalog, unread or touched changes. */
    #reason(
        version: string,
        touched: readonly Change[] | undefined,
    ): "first" | "catalog" | "unread" | "touched" | "evicted" {
        // list at the first listing
        const last = this.#listing;
        if (last === undefined) {
            return "first";
        }
        // list for another catalog
        else if (version !== last.version) {
            return "catalog";
        }
        // list once the log lacks the changes, such as an unlogged table's
        else if (touched === undefined) {
            return "unread";
        }
        // list for the changes touching the last listing's reads
        else if (touched.length > 0) {
            return "touched";
        }
        // list after an eviction
        else {
            return "evicted";
        }
    }

    /** List the requested replicas, reusing untouched keys, and write the changed requests. */
    async #list(
        subscriber: Subscriber,
        changes: readonly Change[] | undefined,
        checkpoint: {
            readonly cursor: { readonly name: string; readonly tables: readonly Table[] };
            readonly sequence: number;
            readonly expiresAt: number;
        },
    ): Promise<ReadSet> {
        // list the requests, a primary following nothing at its own scope, whose rows it writes here
        const { database } = this.store;
        const reads = new ReadSet();
        const view = database.snapshot().recording(reads);
        const { scope } = this.store;
        const chain = (await this.store.chain(view))?.kind;
        const isPrimary = chain === "home" || chain === "pending";
        const entries = (await subscriber.subscriptions(view, changes)).filter(
            (entry) => !isPrimary || entry.subscription.scope !== scope,
        );
        const named = new Set(entries.map((entry) => ObjectSink.#key(entry.subscription)));
        const held = await sync.ReplicaSet.subscriptions(view, "pull");
        const requests = await Promise.all(
            [
                ...held
                    .filter((replica) => !named.has(ObjectSink.#key(replica)))
                    .map((replica) => ({
                        action: "drop" as const,
                        subscription: replica,
                        home: null,
                    })),
                ...entries.map(({ subscription, home }) => ({
                    action: "follow" as const,
                    subscription,
                    home,
                })),
            ].map(async (request) => {
                const key = ObjectSink.#key(request.subscription);

                return {
                    ...request,
                    key,
                    scope: request.subscription.scope,
                    digest: await this.#requestDigest(key, request.action, request.subscription),
                };
            }),
        );

        // write the requests whose digest changed, and remove the ones no longer asked for
        const stored = new Map(
            (await view.read(replicaRequest).findMany()).map((row) => [row.key, row.digest]),
        );
        const changed = requests.filter((request) => stored.get(request.key) !== request.digest);
        const kept = new Set(requests.map((request) => request.key));
        for (const key of this.#digests.keys()) {
            if (!kept.has(key)) {
                this.#digests.delete(key);
            }
        }
        const removed = [...stored.keys()].filter((key) => !kept.has(key));
        if (changed.length > 0 || removed.length > 0) {
            await database.transaction(async (transaction) => {
                for (const request of changed) {
                    await transaction
                        .insert(replicaRequest)
                        .values(request)
                        .onConflictDoUpdate({ target: replicaRequest.key, set: request });
                }
                for (const key of removed) {
                    await transaction.delete(replicaRequest).where(eq(replicaRequest.key, key));
                }
                await transaction.log.advance(
                    checkpoint.cursor,
                    checkpoint.sequence,
                    checkpoint.expiresAt,
                );
            });
        }
        // advance the cursor checkpoint alone when no request row changed
        else {
            await database.log.advance(
                checkpoint.cursor,
                checkpoint.sequence,
                checkpoint.expiresAt,
            );
        }

        return reads;
    }

    /** Digest a replica request, reusing the cached digest while its payload matches. */
    async #requestDigest(
        key: string,
        action: "follow" | "drop",
        subscription: sync.SubscriptionRecord,
    ): Promise<Digest> {
        // reuse the cached digest when the serialized request is unchanged
        const payload = { action, subscription };
        const canonical = canonicalize(payload);
        const cached = this.#digests.get(key);
        if (cached !== undefined && cached.canonical === canonical) {
            return cached.digest;
        }
        const digest = await Digest.json(payload, this.store.environment.crypto);
        this.#digests.set(key, { canonical, digest });

        return digest;
    }

    /** Read the watched changes since the last listing up to a sequence, absent to list afresh. */
    async #changes(through: number, version: string): Promise<readonly Change[] | undefined> {
        // list afresh at the first listing and once the store serves another catalog
        const last = this.#listing;
        if (last === undefined || version !== last.version) {
            return undefined;
        }
        const after = last.sequence;

        // read every page up to the sequence from the feed or log, listing afresh once dropped or unlogged
        const tables = this.#replicaWatches();
        const isLogged = tables.every((table) => table[TABLE].retention !== "none");
        const watches = tables.map((table) => dataflow.Watch.of(table, "every"));
        if (isLogged && !this.store.feed.isChanged(watches, after)) {
            return [];
        }
        const changes = await this.store.feed.changesThrough(
            watches,
            after,
            through,
            this.store.database,
        );
        if (changes === undefined) {
            return undefined;
        }

        return changes.length === 0 && !isLogged ? undefined : changes;
    }

    /** List the tables whose changes decide the replicas again, none the follows write. */
    #replicaWatches(): Table[] {
        // watch the scopes, the replicated scope types and the rows the follows key on
        const scopes = this.store.replicated
            .filter((object) => object.policy.definition.scope === true)
            .map((object) => object.table);

        return [...new Set([Scope.table, ...scopes, ...this.store.watched])];
    }

    /** Follow or drop one requested replica until stopped, revised as its request changes. */
    async #follow(
        subscriber: Subscriber,
        initial: ReplicaRequest,
        following: Following,
    ): Promise<void> {
        // follow the request as it stands, then each revision of it
        const { signal } = following;
        const { key } = initial;
        this.#refused.delete(key);
        let request: ReplicaRequest | undefined = initial;
        while (request !== undefined && !signal.aborted) {
            // revise the follow once the request changes, requesting it at the log's position now
            const revised = new AbortController();
            const revision = await this.store.database.log.position();
            const { refresh } = this.store;
            const current: Request = {
                subscription: {
                    ...request.subscription,
                    revision,
                    ...(refresh === undefined ? {} : { refresh }),
                },
                moves: new Notify(),
            };
            const watching = new TaskGroup(revised.signal);
            const watched = request;
            watching.run(() => this.#watch(key, watched, current, revised, following));

            // follow a requested replica, or drop an unrequested one and wait for a change
            const until = AbortSignal.any([signal, revised.signal]);
            try {
                // wait for the store before dropping its former chain
                const chain = ObjectSink.chainName(this.store.scope);
                if (request.action !== "follow" && request.subscription.name === chain) {
                    await this.store.ready(until);
                }

                // follow a requested replica
                if (request.action === "follow") {
                    await this.#followReplica(subscriber, request, current, until, following);
                }
                // drop an unrequested replica and wait for a change
                else {
                    await dataflow.Replica.drop(
                        this.store.database,
                        { ...request.subscription, tables: [] },
                        {
                            isHome: (table, row) => this.store.isHome(table, row),
                            ...this.#orphanClock(),
                        },
                    );
                    following.synced();
                    await waitAborted(until);
                }
            } catch (error) {
                // fail on anything but a revised request
                if (error !== revised.signal.reason) {
                    // log a failed follow with the types the store follows, though not a shutdown
                    if (!signal.aborted) {
                        const { log: telemetry } = TelemetryScope.of(
                            import.meta.destack.package,
                            this.store.environment.telemetry,
                        );
                        telemetry.warn("destack.replica.failed", {
                            "destack.replica.key": key,
                            "destack.replica.publication": request.subscription.publication,
                            "destack.object.types": this.store.followed.objects.map((object) =>
                                sync.ObjectTypeReference.key(object.typeReference),
                            ),
                            ...Failure.attributes(Failure.of(error)),
                        });
                    }

                    // note a lasting failure, which a later query retries at once
                    if (!Failure.isTransient(Failure.of(error))) {
                        this.#refused.set(key, request.subscription);
                    }

                    // wait out a scope its home does not know, as it does once it removed the scope
                    if (!sync.SyncError.is(error, "SCOPE_NOT_FOUND")) {
                        throw error;
                    }
                    await this.#retried(key, request, until, following);
                }
            } finally {
                // end the request watch
                revised.abort();
                await watching.close();
            }
            request = await this.#read(key);
        }

        // hold a removed request's key until the loop stops it
        this.#recover(key);
        following.synced();
        await waitAborted(signal);
    }

    /** Count a failed follow, and report it once the failures last. */
    #fail(key: string, replica: sync.SubscriptionRecord, failure: Failure): void {
        // count the failure
        const outage = this.#outages.get(key) ?? new Outage(this.store.clock, OUTAGE_WAIT);
        this.#outages.set(key, outage);
        outage.fail();

        // report a lasting failure
        if (outage.isLasting) {
            this.failing.set(new Map(this.failing.value).set(key, { replica, failure }));
        }
    }

    /** Remove the failures of a follow. */
    #recover(key: string): void {
        // remove the count and the report
        this.#outages.delete(key);
        const failing = new Map(this.failing.value);
        if (failing.delete(key)) {
            this.failing.set(failing);
        }
    }

    /** Follow a scope's refused replicas again, counting an attempt for the loop to run. */
    async resume(scope: string): Promise<void> {
        // forget the refusals of the scope
        const { database } = this.store;
        const refused = [...this.#refused].filter(([, replica]) => replica.scope === scope);
        for (const [key, replica] of refused) {
            this.#refused.delete(key);
            new sync.ReplicaSet(database).resume(replica);
        }

        // count an attempt on their requests
        if (refused.length > 0) {
            const keys = refused.map(([key]) => key);
            await database.transaction((transaction) =>
                transaction
                    .update(replicaRequest)
                    .set({ attempts: sql`${replicaRequest.attempts} + 1` })
                    .where(inArray(replicaRequest.key, keys))
                    .execute(),
            );
        }
    }

    /** Read one replica's request, absent once removed. */
    #read(key: string): Promise<ReplicaRequest | undefined> {
        const { database } = this.store;

        return database.state.scope.span("destack.replica.request.read", {}, () =>
            database.snapshot().read(replicaRequest).findFirst({ where: { key } }),
        );
    }

    /** Wait until a request is tried again, or until it is revised or stopped. */
    async #retried(
        key: string,
        request: ReplicaRequest,
        until: AbortSignal,
        following: Following,
    ): Promise<void> {
        // leave the settling to the store, which refused its waits
        following.synced();

        // read the request at each change of its row, waiting from before the read to miss none
        let next: ReplicaRequest | undefined = request;
        while (!until.aborted && next?.attempts === request.attempts) {
            const changed = following.changed();
            next = await this.#read(key);
            if (next?.attempts === request.attempts) {
                await Promise.race([changed, waitAborted(until)]);
            }
        }
        this.#refused.delete(key);
    }

    /** Watch a followed request: move a reshaped one in place, and revise any other change. */
    async #watch(
        key: string,
        request: ReplicaRequest,
        current: Request,
        revised: AbortController,
        following: Following,
    ): Promise<void> {
        let watched = request;
        while (!revised.signal.aborted) {
            // wait for the request's row to change
            await abortable(following.changed(), revised.signal);
            const next = await this.#read(key);

            // keep an unchanged request
            if (next?.digest === watched.digest) {
                watched = next;
            }
            // move a follow of other parameters in place, waking its request
            else if (
                next !== undefined &&
                watched.action === "follow" &&
                next.action === "follow" &&
                this.#isReshape(watched.subscription, next.subscription)
            ) {
                const revision = await this.store.database.log.position();
                const { refresh } = this.store;
                current.subscription = {
                    ...next.subscription,
                    revision,
                    ...(refresh === undefined ? {} : { refresh }),
                };
                current.moves.notify();
                watched = next;
            }
            // revise any other change
            else {
                revised.abort(new DOMException("the request was revised", "AbortError"));
            }
        }
    }

    /** Follow a requested replica, failing on its source's refusal unless the request changed. */
    async #followReplica(
        subscriber: Subscriber,
        request: ReplicaRequest,
        current: Request,
        until: AbortSignal,
        following: Following,
    ): Promise<void> {
        // read the replica and its publisher
        const publisher = present(
            subscriber.publisher,
            `the publisher of ${request.key}`,
        )(present(request.home, `the home of ${request.key}`));
        const replica = this.store.source.buildReplica(request.subscription);
        const key = ObjectSink.#key(request.subscription);
        const active = {
            subscription: request.subscription,
            replica,
            version: this.store.version,
        };
        this.#active.set(key, active);
        const publication = this.store.source.publication(request.subscription);
        const { audience } = publication;

        // confirm or rebase the outbox's predictions on every replica, forwarding relay confirmations
        const outbox = this.store.outbox;
        const prediction = outbox?.prediction;
        const synced = () => {
            this.#recover(request.key);
            following.synced();
        };
        const wait = publisher.wait;
        try {
            // follow the replica until stopped
            const followed = replica.follow(
                this.store.database,
                (from, stream, given) => {
                    const subscription = present(given, "the followed subscription");

                    return this.#stream(
                        publisher,
                        { ...subscription, ...from },
                        this.#replica(subscription),
                        stream,
                    );
                },
                until,
                {
                    get subscription() {
                        return current.subscription;
                    },
                    audience,
                    direction: "pull",
                    synced,
                    isHome: (table, row) => this.store.isHome(table, row),
                    ...this.#orphanClock(),
                    lag: this.store.authorizer.schema.lag,
                    network: ObjectRemote.is(publisher)
                        ? ObjectSink.#online(this.store.environment.network, publisher.connection)
                        : this.store.environment.network,
                    received: (page) => this.store.receive(page),
                    reshape: (subscription) => {
                        // replace the active replica for the reshaped subscription
                        const reshaped = this.#replica(subscription);
                        active.subscription = subscription;
                        active.replica = reshaped;
                        active.version = this.store.version;

                        return reshaped;
                    },
                    ...(wait === undefined
                        ? {}
                        : {
                              wait: (from, waitSignal, subscription) =>
                                  wait(
                                      {
                                          ...present(subscription, "the followed subscription"),
                                          ...from,
                                      },
                                      waitSignal,
                                  ),
                          }),
                    ...(prediction === undefined ? {} : { prediction }),
                    ...(outbox === undefined
                        ? {}
                        : {
                              confirmed: (origins: ReadonlyMap<string, readonly string[]>) =>
                                  outbox.confirm(origins),
                          }),
                },
            );
            await Promise.all([
                followed,
                ObjectSink.#forward(current, publisher, this.store.database, until),
            ]);
        } catch (error) {
            // refuse the store's waits on a failure
            if (error !== until.reason) {
                this.store.refuse(error, replica.scope);
            }

            // mark a lasting one, as the stream does not fail with a moved request
            const failure = Failure.of(error);
            if (error !== until.reason && !Failure.isTransient(failure)) {
                new sync.ReplicaSet(this.store.database).fail(replica, failure);

                // count a failure that is retried
                if (Failure.isFinal(failure)) {
                    this.#recover(request.key);
                } else {
                    this.#fail(request.key, request.subscription, failure);
                }
            }

            // wait out the connection's refusal
            if (ObjectSink.#isRefusal(publisher, error)) {
                await publisher.connection.until(
                    (state) => ObjectConnectionState.refusal(state) === undefined,
                    until,
                );

                return;
            }
            throw error;
        } finally {
            // drop the live replica when this follow ends, aborts or closes
            if (this.#active.get(key) === active) {
                this.#active.delete(key);
            }
        }
    }

    /** Stream a publisher's pages, ending before the first one once their tables changed. */
    async *#stream(
        publisher: sync.Publisher,
        subscription: sync.Subscription,
        replica: dataflow.Replica,
        signal: AbortSignal,
    ): AsyncGenerator<sync.Page> {
        // stream a source without packages as it is
        if (!ObjectRemote.is(publisher)) {
            yield* publisher.stream(subscription, signal);

            return;
        }
        for await (const { packages, ...page } of publisher.stream(subscription, signal)) {
            // upgrade to the home's packages, and stream again once they changed the tables
            if (packages !== undefined) {
                await this.store.upgrade?.(packages, publisher, subscription.scope);
                if (!replica.hasTablesOf(this.store.source.buildReplica(subscription))) {
                    return;
                }
            }
            yield page;
        }
    }

    /** Report whether a failure is the refusal of the publisher's connection. */
    static #isRefusal(publisher: sync.Publisher, error: unknown): publisher is ObjectRemote {
        return (
            ObjectRemote.is(publisher) &&
            ObjectConnectionState.isRefusal(publisher.connection.value, error)
        );
    }

    /** Send a follow's request to its publisher each time its parameters move. */
    static async #forward(
        current: Request,
        publisher: sync.Publisher,
        database: DatabaseConnection,
        signal: AbortSignal,
    ): Promise<void> {
        let moves = current.moves.signal;
        while (!signal.aborted) {
            // wait for the subscription to move, taking the next move's signal before requesting
            await waitAborted(signal, moves);
            moves = current.moves.signal;

            // request the moved subscription as this follower's log, failing the follow on a refusal
            if (!signal.aborted) {
                const origin = (await database.log.position()).log;
                await publisher.request({ ...current.subscription, origin });
            }
        }
    }

    /** Decide whether a follow changes only its parameters. */
    #isReshape(subscription: sync.SubscriptionRecord, next: sync.SubscriptionRecord): boolean {
        // compare the subscriptions beside their parameters
        const { parameters: _parameters, ...identity } = subscription;
        const { parameters: _next, ...nextIdentity } = next;

        return canonicalize(identity) === canonicalize(nextIdentity);
    }

    /** Read a store's scope and the scopes above it, up to the universe. */
    async ancestry(target: string, view: Snapshot): Promise<readonly string[]> {
        // read the chain above a placed scope, the universe alone above an unplaced one
        const kind = await this.#chain(target, view);

        return kind === undefined
            ? [...new Set([target, Scope.universe.id])]
            : this.#ancestry(view, target, kind);
    }

    /** List the replicas a store's decisions read, each with the scope whose home publishes it. */
    async chains(
        target: string,
        view: Snapshot,
    ): Promise<
        {
            readonly subscription: sync.SubscriptionRecord;
            readonly home: string;
        }[]
    > {
        // follow nothing at the universe, nor for a scope without a known chain
        const kind = await this.#chain(target, view);
        if (kind === undefined) {
            return [];
        }

        // replicate the scope chain, and the universe rows it reads
        const served = this.store.objects.filter((object) => object.storage === "durable");
        const known = [...this.store.objects, ...this.store.replicated];
        const isLiving = served.some((object) =>
            object.scopes.some((scope) => !known.some((type) => type.same(scope))),
        );
        const isScoped = isLiving || kind.kind === "home";
        const scoped = await this.#scopeChain(view, target, kind, isScoped);

        // leave the scope chain's scopes to it, else let the via replicas cover the store's scope
        const chained = new Set(
            isScoped ? [target, ...scoped.map((subscription) => subscription.scope)] : [],
        );

        // read the replicated scopes outside the chain that served objects live in or relate to
        const living = this.store.replicated.filter((scope) =>
            served.some((object) =>
                [...object.scopes, ...object.related].some((type) => type.same(scope)),
            ),
        );
        const outside = await Promise.all(
            living.map(async (scope) => {
                // read the scope rows the database has
                const rows = await view.read(scope.table).findMany();

                // leave the chain's scopes, suspended scopes, and the partitions other stores home
                const { partitions } = this.store;
                const running = scope.has(suspendable)
                    ? rows.filter((row) => !Suspendable.isSuspended(row))
                    : rows;
                const stored = running
                    .map((row) => ({
                        id: schema.string().parse(row["id"]),
                        scope: schema.string().parse(row["scope"]),
                    }))
                    .filter(
                        (row) =>
                            !chained.has(row.id) &&
                            (!scope.isPartition || partitions.includes(row.id)),
                    );

                // leave the rows a subject's follow includes, which their source decided for that subject
                const replicaKeys = await this.#replicaKeys(scope.table, stored, view);

                return stored.filter((row) => !replicaKeys.has(Key.name(scope.table, row)));
            }),
        );

        // replicate the chains of the store's outside scopes from the universe
        const via = await this.#viaChain(view, target, outside.flat());

        return [
            ...scoped.map((subscription) => ({ subscription, home: target })),
            ...via.map((subscription) => ({ subscription, home: Scope.universe.id })),
        ];
    }

    /** List a scope chain's replicas: each scope's access rows and each type it propagates. */
    async #scopeChain(
        view: Snapshot,
        target: string,
        options: ChainOptions,
        isScoped: boolean,
    ): Promise<sync.SubscriptionRecord[]> {
        // read the scope and its ancestors, up to the universe
        const chain = await this.#ancestry(view, target, options);
        const ancestors = chain.slice(1);

        // replicate the universe's grants alone for a store outside its scope chain
        let replicated: string[] = [Scope.universe.id];
        if (isScoped) {
            // replicate a home's chain above it, and a follower's from itself
            replicated = options.kind === "home" ? ancestors : chain;
        }

        // replicate each scope's access rows and propagated types for the target, in one replica of the nearest
        const [nearest] = replicated;
        if (nearest === undefined) {
            throw new TypeError(`the chain of '${target}' replicates no scope`);
        }

        return [
            this.store.source.chainPublication.subscription({
                name: ObjectSink.chainName(target),
                scope: nearest,
                target,
                parameters: {
                    scopes: chain,
                    local: [...this.store.authorizer.schema.local],
                    replicated: replicated.map((scope) => ({
                        scope,
                        types: isScoped ? this.#propagatedTypes(scope) : [],
                    })),
                    via: [],
                    between: [],
                },
            }),
        ];
    }

    /** Read a scope's known chain, absent at the universe, without a chain or while pending. */
    async #chain(target: string, view: Snapshot): Promise<ChainOptions | undefined> {
        const chain = target === Scope.universe.id ? undefined : await this.store.chain(view);

        return chain?.kind === "pending" ? undefined : chain;
    }

    /** Read a placed scope, its parent and the parent's ancestors, up to the universe. */
    async #ancestry(view: Snapshot, target: string, options: ChainOptions): Promise<string[]> {
        // read the parent's row
        const [row] = await Scope.read(view, [options.parent]);

        return [...new Set([target, options.parent, ...(row?.ancestors ?? []), Scope.universe.id])];
    }

    /** List the one replica of the chains above a follower's outside scopes, in the universe. */
    async #viaChain(
        view: Snapshot,
        target: string,
        via: readonly { readonly id: string; readonly scope: string | null }[],
    ): Promise<sync.SubscriptionRecord[]> {
        // request nothing without a replicated scope
        if (via.length === 0) {
            return [];
        }

        // read the replicated scopes' ancestors and containing scopes in one query
        const replicated = new Set(via.map((object) => object.id));
        const rows = await view
            .read(Scope.table)
            .findMany({ where: { scope: { in: [...replicated] } } });
        const containing = [
            ...via.flatMap((object) => (object.scope === null ? [] : [object.scope])),
            ...rows.flatMap((row) => row.ancestors),
        ];
        const between = [
            ...new Set(
                containing.filter((scope) => scope !== Scope.universe.id && !replicated.has(scope)),
            ),
        ].toSorted();
        const outside = { via: [...replicated].toSorted(), between };

        // replicate the outside chains at the universe with the rows they store, in one replica
        return [
            this.store.source.chainPublication.subscription({
                name: ObjectSink.viaName(target),
                scope: Scope.universe.id,
                target,
                parameters: {
                    scopes: [],
                    local: [],
                    replicated: [{ scope: Scope.universe.id, types: this.#outsideTypes() }],
                    ...outside,
                },
            }),
        ];
    }

    /** List the replicated types a scope propagates to the store, less those it writes. */
    #propagatedTypes(scope: string): ObjectTypeReference[] {
        const { authorizer } = this.store;

        return authorizer.schema.replicated.filter(
            (type) => authorizer.chain.propagates(type, scope) && !this.store.writes(type, scope),
        );
    }

    /** List the propagated and scoped types that outside scopes store for the store. */
    #outsideTypes(): ObjectTypeReference[] {
        const { authorizer } = this.store;

        return [
            ...authorizer.schema.replicated.filter(
                (type) => authorizer.schema.requireMapping(type).propagated !== undefined,
            ),
            ...authorizer.schema.scoped,
        ];
    }

    /** Read the store's replica of the outside chains its objects read, absent without one. */
    async outside(view: Snapshot): Promise<sync.SubscriptionRecord | undefined> {
        const name = ObjectSink.viaName(this.store.scope);
        const chains = await this.chains(this.store.scope, view);

        return chains.find(({ subscription }) => subscription.name === name)?.subscription;
    }

    /** Build the name of a target's chain replicas, one record per follower. */
    static chainName(target: string): string {
        return sync.Subscription.replicaName(CHAIN_PUBLICATION, target);
    }

    /** Build the name of the replica of the outside chains a target reads. */
    static viaName(target: string): string {
        return `${ObjectSink.chainName(target)}/via`;
    }

    /** List the keys of some scope rows a follow on a subject's behalf includes here. */
    async #replicaKeys(
        table: Table,
        rows: readonly { readonly id: string; readonly scope: string }[],
        view: Snapshot,
    ): Promise<Set<string>> {
        // read the replicas that follow on a subject's behalf
        if (rows.length === 0) {
            return new Set();
        }
        const following = await view
            .read(sync.replicaSubscription)
            .findMany({ where: { subject: { isNotNull: true } } });
        const names = new Set(following.map((entry) => `${entry.name} ${entry.scope}`));

        // read which of the rows they store
        const held = await view.read(sync.replicaKey).findMany({
            where: {
                table: table[TABLE].sqlName,
                key: { in: rows.map((row) => Key.name(table, row)) },
            },
        });

        return new Set(
            held
                .filter((entry) => names.has(`${entry.name} ${entry.scope}`))
                .map((entry) => entry.key),
        );
    }

    /** Wake a sleeping follow when the OS network or remote connection returns online. */
    static #online(
        network: Pick<Network, "online">,
        connection: Observable<ObjectConnectionState>,
    ): Pick<Network, "online"> {
        return {
            online: async (signal: AbortSignal): Promise<void> => {
                // wake on a transition to online without spinning when already online
                const reconnected = new Promise<void>((resolve) => {
                    // track whether the connection was non-online before returning
                    let wasOffline = connection.value.status !== "online";
                    const stop = connection.listen((state) => {
                        // note a drop, or wake once the connection returns online
                        if (state.status !== "online") {
                            wasOffline = true;
                        } else if (wasOffline) {
                            stop();
                            resolve();
                        }
                    });
                    signal.addEventListener(
                        "abort",
                        () => {
                            stop();
                            resolve();
                        },
                        { once: true },
                    );
                });
                await Promise.race([network.online(signal), reconnected]);
            },
        };
    }
}

/** A follow's subscription and its moves. */
interface Request {
    /** The subscription at its latest revision. */
    subscription: sync.Subscription;
    /** The moves of the subscription. */
    readonly moves: Notify;
}
