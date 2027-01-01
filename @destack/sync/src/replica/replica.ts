import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import {
    and,
    asc,
    count,
    eq,
    gt,
    gte,
    inArray,
    Key,
    type Insert,
    lt,
    not,
    or,
    sql,
    TABLE,
    type SQL,
    Condition,
    Namespace,
    Predicate,
    Order,
    Scalar,
    DatabaseError,
    type Row,
    type ColumnValue,
    type Relation,
    Relations,
    Table,
    Change,
    LogPosition,
} from "@destack/db";
import { type DatabaseConnection, type Snapshot, type Transaction } from "@destack/db/database";
import type { QuerySelection, Query, Item } from "../query/query.ts";
import { SyncError } from "../error/error.ts";
import {
    nth,
    schema,
    canonicalize,
    Digest,
    found,
    zip,
    type JsonObject,
    JsonValue,
} from "@destack/schema";
import { Page, type ReplicaTables, type ResultChange, type RowChange } from "../query/page.ts";
import {
    PublicationAudience,
    Subscription,
    type SubscriptionRecord,
    type Resumption,
} from "./publication.ts";
import { Subject } from "../call/subject.ts";
import type { AggregateGroup } from "../query/aggregate.ts";
import { Node } from "../query/node.ts";
import type {
    ChangeCheck,
    Confirmation,
    Prediction,
    RebaseReason,
} from "../prediction/prediction.ts";
import { EVERYONE } from "../feed/audience.ts";
import { Dataflow } from "../dataflow/dataflow.ts";
import { Filter } from "../dataflow/filter.ts";
import { Run } from "../dataflow/run.ts";
import { Trace, type Group, type Upstream } from "../dataflow/upstream.ts";
import { scopeTable } from "../scope/table.ts";
import {
    type Clock,
    OUTAGE_RETRY,
    exceptionAttributes,
    Backoff,
    type Network,
    RetryPolicy,
    Telemetry,
} from "@destack/environment";
import {
    replica,
    replicaScope,
    replicaPosition,
    replicaSubscription,
    replicaPage,
    replicaResult,
    replicaGap,
    replicaKey,
    type ReplicaDirection,
} from "./table.ts";
import { ReplicaRecord, ReplicaSet, type Layouts, type ReplicaPosition } from "./set.ts";

/** The staged pages a run's completion reads at once. */
const STAGED_BATCH = 8;

/** The staged changes held in memory before a run spills to the stage table. */
const STAGED_MEMORY_ROWS = 10_000;

/** The retained keys a snapshot's completion reads at once. */
const PRUNE_BATCH = 1000;

/** The lags a stream goes without a page before its follow ends it: two, past a late beat. */
const SILENT_LAGS = 2;

/** How a follow retries a source lapsing fresh credentials before any page: 5 tries, about 15 s. */
const LAPSE_RETRY = RetryPolicy.of({ maximumAttempts: 5 });

/** How a follow waits out its issuer refusing the follower: from 1 s, at most 100 s apart. */
const REFUSAL_RETRY = RetryPolicy.of();

/**
 * How a follow waits out a source that answers as down without a return: at most 30 s apart.
 *
 * A proxy answers so during a deploy, after which an open page follows again within the 30 s.
 */
const DOWN_RETRY = RetryPolicy.of({ maximumInterval: 30_000, jitter: "full" });

/** How long a stream stays open to restore its follow: the longest wait of `OUTAGE_RETRY`. */
const RESTORE_MILLISECONDS = OUTAGE_RETRY.maximumInterval;

/** A group's values as a retained group's canonical JSON text has them. */
const GroupValues = schema.record(schema.string(), Scalar);

/** The relations of replicas without includes. */
const NO_RELATIONS = new Relations();

/** How far an apply got in its stream: its buffered run, its record and the position it reached. */
interface ApplyProgress {
    /** The incomplete pages buffered in memory for the current run. */
    readonly pages: readonly Page[];
    /** The changes buffered in memory for the current run. */
    readonly rows: number;
    /** The pages spilled to the stage table for the current run. */
    readonly spilled: number;
    /** The mutations the current run confirms. */
    readonly mutations: readonly string[];
    /** Whether the current run is a snapshot. */
    readonly isSnapshot: boolean;
    /** The parameters the stream reflects from its last reshaped page on. */
    readonly parameters: Page["parameters"];
    /** The replica's record, absent before its first applied run. */
    readonly record: ReplicaRecord | undefined;
    /** The position the stream reached in memory, absent before its first applied run. */
    readonly reached: ReplicaPosition | undefined;
}

/** A local replica of one scope's rows in a remote database's tables. */
export class Replica {
    /** The replica's name. */
    readonly name: string;
    /** The scope whose rows the replica stores. */
    readonly scope: string;
    /** The tables the replica lists, parents first, without those only its includes reach. */
    readonly roots: readonly Table[];
    /** The replicated tables: the roots and the tables their includes reach, parents first. */
    readonly tables: readonly Table[];
    /** The conditions on each table's replicated rows, which match any of them. */
    readonly where: ReadonlyMap<Table, readonly Condition[]>;
    /** The scopes of each table whose rows live outside the replica's scope, or in several. */
    readonly scopes: ReadonlyMap<Table, readonly string[]>;
    /** The tables whose rows are replicated from each row's scope. */
    readonly everywhere: ReadonlySet<Table>;
    /** The parent tables of each cross-scope table: each row lives in a parent row's scope. */
    readonly within: ReadonlyMap<Table, readonly Table[]>;
    /** The rows each table's rows include within the replica's scopes, nested as query includes. */
    readonly includes: ReadonlyMap<Table, NonNullable<QuerySelection["with"]>>;
    /** The relations of each table the includes follow, by name. */
    readonly relations: Relations;
    /** Whether the source may store a replica itself, which the replica follows to its home. */
    readonly isRelayed: boolean;
    /** The scopes the replica reads beyond its scope, sorted. */
    readonly reads: readonly string[];
    /** The replicated tables, by SQL name. */
    readonly #replicated: ReadonlyMap<string, Table>;

    /** Define a replica of a scope's rows in some tables. */
    constructor(definition: {
        /** The replica's name. */
        readonly name: string;
        /** The scope whose rows the replica stores. */
        readonly scope: string;
        /** The tables the replica lists, parents first. */
        readonly tables: readonly Table[];
        /** The conditions on each table's replicated rows, which match any, none by default. */
        readonly where?: ReadonlyMap<Table, readonly Condition[]>;
        /** The scopes of each table with rows outside the replica's scope, none by default. */
        readonly scopes?: ReadonlyMap<Table, readonly string[]>;
        /** The tables whose rows are replicated from each row's scope, none by default. */
        readonly everywhere?: ReadonlySet<Table>;
        /** The parent tables of each table replicated across scopes, none by default. */
        readonly within?: ReadonlyMap<Table, readonly Table[]>;
        /** The rows each table's rows include, none by default. */
        readonly includes?: ReadonlyMap<Table, NonNullable<QuerySelection["with"]>>;
        /** The relations of each table the includes follow, none by default. */
        readonly relations?: Relations;
        /** Whether the source may store a replica itself, true by default. */
        readonly isRelayed?: boolean;
    }) {
        // store the identity
        this.name = definition.name;
        this.scope = definition.scope;
        this.where = definition.where ?? new Map();
        this.scopes = definition.scopes ?? new Map();
        this.everywhere = definition.everywhere ?? new Set();
        this.within = definition.within ?? new Map();
        this.includes = definition.includes ?? new Map();
        this.relations = definition.relations ?? NO_RELATIONS;
        this.isRelayed = definition.isRelayed ?? true;

        // hold the queried tables and every table their includes reach
        const reached = [...this.includes].flatMap(([table, included]) =>
            Node.tables({ table, scopes: [this.scope], with: included, relations: this.relations }),
        );
        this.roots = definition.tables;
        this.tables = [...new Set([...definition.tables, ...reached])];
        this.#replicated = new Map(this.tables.map((table) => [table[TABLE].sqlName, table]));

        // list the scopes the replica reads beyond its scope
        const reads = [...new Set([...this.scopes.values()].flat())]
            .filter((scope) => scope !== this.scope)
            .toSorted();
        this.reads = reads;
    }

    /** Decide whether the replica contains a scope's rows: its own scope, or one it reads. */
    contains(scope: string): boolean {
        return scope === this.scope || this.reads.includes(scope);
    }

    /** Join replicas of several scopes into one replica of a scope. */
    static union(name: string, scope: string, replicas: readonly Replica[]): Replica {
        // list the tables in the order the replicas list them, parents first
        const tables = [...new Set(replicas.flatMap((each) => each.roots))];
        const where = new Map<Table, readonly Condition[]>();
        const scopes = new Map<Table, readonly string[]>();
        const everywhere = new Set<Table>();
        for (const table of tables) {
            // read a table as its replicas read it, each arm within its own scopes unless it reads every scope
            const reading = replicas.filter((each) => each.roots.includes(table));
            const arms = reading.flatMap((each): readonly Condition[] => {
                const conditions = each.where.get(table);
                const scoped = Node.scoped(each.scopes.get(table) ?? [each.scope]);

                return each.everywhere.has(table) || reading.length === 1
                    ? (conditions ?? [{}])
                    : (conditions ?? [{}]).map((condition) => ({ AND: [scoped, condition] }));
            });
            if (reading.length > 1 || reading.some((each) => each.where.has(table))) {
                where.set(table, arms);
            }

            // read every scope once any replica does, and record the scopes the rows live in
            if (reading.some((each) => each.everywhere.has(table))) {
                everywhere.add(table);
            }
            scopes.set(table, [
                ...new Set(reading.flatMap((each) => each.scopes.get(table) ?? [each.scope])),
            ]);
        }

        // keep the parents, includes and relations of every replica
        const within = new Map(replicas.flatMap((each) => [...each.within]));
        const includes = new Map<Table, NonNullable<QuerySelection["with"]>>();
        const related = new Set(replicas.map((each) => each.relations));
        related.delete(NO_RELATIONS);
        const relations = related.size <= 1 ? [...related][0] : Relations.merge(...related);
        for (const each of replicas) {
            for (const [table, included] of each.includes) {
                includes.set(table, { ...includes.get(table), ...included });
            }
        }

        return new Replica({
            name,
            scope,
            tables,
            where,
            scopes,
            everywhere,
            within,
            includes,
            ...(relations === undefined ? {} : { relations }),
            isRelayed: replicas.every((each) => each.isRelayed),
        });
    }

    /** The queries a fenced source's capture reads: every replicated table, unlogged ones too. */
    get captured(): Record<string, Query> {
        // refuse tables replicated across scopes
        if (this.within.size > 0) {
            throw SyncError.of(
                "SCOPE_INVALID",
                `replica '${this.name}' is invalid: tables across scopes are not capturable`,
            );
        }
        // refuse tables held through includes
        else if (this.tables.length > this.roots.length) {
            throw SyncError.of(
                "SCOPE_INVALID",
                `replica '${this.name}' is invalid: rows of other tables are not capturable`,
            );
        }

        return Object.fromEntries(
            this.tables.map((table) => [
                table[TABLE].sqlName,
                this.#query(table, this.#condition(table)),
            ]),
        );
    }

    /** The queries the replica follows by table: its logged tables and the source's record. */
    get queries(): Record<string, Query> {
        // follow each queried logged table outside a parent's rows
        const queries = this.roots
            .filter((table) => !this.within.has(table) && table[TABLE].retention !== "none")
            .flatMap((table): [string, Query][] => {
                // include the parent's children and the declared includes
                const included = this.includes.get(table);
                const nested = this.#children(table).with;
                const selection =
                    included === undefined && nested === undefined
                        ? {}
                        : { with: { ...nested, ...included } };

                // follow each condition as a query of its own, named by its digest
                const name = table[TABLE].sqlName;
                const conditions = this.where.get(table) ?? [undefined];

                return conditions.map((where) => [
                    where === undefined ? name : `${name}:${Digest.name(where)}`,
                    { ...this.#query(table, where), ...selection, relations: this.#relate() },
                ]);
            });

        // follow the source's replica position when relayed
        if (this.isRelayed) {
            queries.push([
                replicaPosition[TABLE].sqlName,
                { table: replicaPosition, scopes: [this.scope], where: { name: this.name } },
            ]);
        }

        return Object.fromEntries(queries);
    }

    /** Build the includes of tables replicated across scopes under a parent table, recursively. */
    #children(parent: Table): { with?: Record<string, QuerySelection> } {
        // include each table living in this table's rows by its relation from the parent
        const children = this.tables.filter(
            (table) => this.within.get(table)?.includes(parent) === true,
        );
        if (children.length === 0) {
            return {};
        }

        return {
            with: Object.fromEntries(
                children.map((table) => [table[TABLE].sqlName, this.#children(table)]),
            ),
        };
    }

    /** Relate the replicated tables to their scopes' tables and to the included ones. */
    #relate(): Relations {
        // relate each replicated table to its children by their scope column
        const relations = new Map<Table, Record<string, Relation>>();
        for (const table of this.tables) {
            for (const parent of this.within.get(table) ?? []) {
                const where = this.#condition(table);
                relations.set(parent, {
                    ...relations.get(parent),
                    [table[TABLE].sqlName]: {
                        table,
                        cardinality: "many",
                        on: { kind: "key", column: "scope", parent: "id" },
                        ...(where === undefined ? {} : { where }),
                    },
                });
            }
        }

        // add the relations the includes follow
        return relations.size === 0
            ? this.relations
            : Relations.merge(this.relations, new Relations(relations));
    }

    /** Build the one condition on a table's replicated rows, none without conditions. */
    #condition(table: Table): Condition | undefined {
        const conditions = this.where.get(table);

        return conditions === undefined || conditions.length === 1
            ? conditions?.[0]
            : { OR: conditions };
    }

    /** Build a query reading a replicated table's rows of a condition in its scope. */
    #query(table: Table, where: Condition | undefined): Query {
        const scopes = this.scopes.get(table) ?? [this.scope];

        return {
            table,
            scopes: this.everywhere.has(table) ? "every" : scopes,
            ...(where === undefined ? {} : { where }),
        };
    }

    /** Wait until the replica reflects its home up to a position. */
    async wait(
        database: DatabaseConnection,
        position: LogPosition,
        signal: AbortSignal,
    ): Promise<void> {
        await new ReplicaSet(database).waitAt([this], position, signal);
    }

    /** Report whether the database stores the replica's record. */
    async isRecorded(snapshot: Snapshot): Promise<boolean> {
        return (
            (await snapshot
                .read(replica)
                .findFirst({ where: { name: this.name, scope: this.scope } })) !== undefined
        );
    }

    /** Refuse publishing the replica to a subscriber whose rows the database replicates into it. */
    async requireAcyclic(database: DatabaseConnection, origin: string): Promise<void> {
        // read the database's replicas with the tables each replicates
        const records = await new ReplicaSet(database).recorded();
        // refuse a replica from the subscriber storing one of the replica's tables, with rows or without yet
        const [cyclic] = records.flatMap((record) => {
            const shared = record.tables.find((table) => this.#replicated.has(table));
            const isFromOrigin = record.log === origin || record.originLog === origin;

            return shared !== undefined && isFromOrigin ? [{ record, shared }] : [];
        });
        if (cyclic !== undefined) {
            const table = found(this.#replicated, cyclic.shared)[TABLE].name;
            throw SyncError.of(
                "FOLLOW_BLOCKED",
                `cannot follow replica '${this.name}' of '${this.scope}': would publish '${table}' back to '${origin}', its source in replica '${cyclic.record.name}' of '${cyclic.record.scope}'`,
            );
        }
    }

    /** Read the replica's source position, absent before a snapshot or after a layout change. */
    async position(database: DatabaseConnection): Promise<LogPosition | undefined> {
        return this.#recordedPosition(await this.#record(database), await this.#layouts(database));
    }

    /** List the scopes each replicated table's rows live in, by SQL name. */
    #living(): Record<string, string[]> {
        return Object.fromEntries(
            this.tables.map((table) => [
                table[TABLE].sqlName,
                [...(this.scopes.get(table) ?? [this.scope])],
            ]),
        );
    }

    /** Write the scopes the replica's tables' rows live in, replacing rows that say otherwise. */
    async #writeLiving(
        transaction: DatabaseConnection,
        record: Pick<ReplicaRecord, "living"> | undefined,
    ): Promise<void> {
        // leave rows that say the same
        const living = ReplicaSet.sortedLiving(this.#living());
        const stored = record?.living ?? {};
        if (JsonValue.equals(stored, living)) {
            return;
        }

        // collect stored living scopes no longer desired
        const key = { name: this.name, scope: this.scope };
        const removed: { readonly table: string; readonly living: string }[] = [];
        for (const [table, scopes] of Object.entries(stored)) {
            const desired = new Set(living[table] ?? []);
            for (const scope of scopes) {
                if (!desired.has(scope)) {
                    removed.push({ table, living: scope });
                }
            }
        }

        // collect desired living scopes not yet stored
        const added: {
            readonly name: string;
            readonly scope: string;
            readonly table: string;
            readonly living: string;
        }[] = [];
        for (const [table, scopes] of Object.entries(living)) {
            const existing = new Set(stored[table] ?? []);
            for (const scope of scopes) {
                if (!existing.has(scope)) {
                    added.push({ ...key, table, living: scope });
                }
            }
        }

        // delete removed rows and insert added rows
        const [firstRemoved, ...otherRemoved] = removed.map((entry) =>
            and(eq(replicaScope.table, entry.table), eq(replicaScope.living, entry.living)),
        );
        if (firstRemoved !== undefined) {
            await transaction
                .delete(replicaScope)
                .where(
                    and(
                        this.#match(replicaScope),
                        otherRemoved.length === 0
                            ? firstRemoved
                            : or(firstRemoved, ...otherRemoved),
                    ),
                );
        }
        if (added.length > 0) {
            await transaction.insert(replicaScope).values(added).onConflictDoNothing();
        }
    }

    /** Read the layout digest of each replicated table, by SQL name. */
    async #layouts({ log }: DatabaseConnection): Promise<Layouts> {
        const digests = await Promise.all(
            this.tables.map(
                async (table) => [table[TABLE].sqlName, await log.layout(table)] as const,
            ),
        );

        return Object.fromEntries(digests);
    }

    /** Read the replica's record, absent before it registered. */
    async #record(database: DatabaseConnection): Promise<ReplicaRecord | undefined> {
        return new ReplicaSet(database).find(this.name, this.scope);
    }

    /** Report whether a record registers what a page follows: subscription, layout and scopes. */
    #isRegistered(
        record: ReplicaRecord | undefined,
        layouts: Layouts,
        page: Page,
        options: ApplyOptions,
    ): boolean {
        // require a record with the page's marks
        if (record === undefined || !Replica.#isMarked(record, page)) {
            return false;
        }

        // require the subscription, or none, decided for the same audience
        const { subscription, audience } = options;
        const isSubscribed =
            subscription === undefined
                ? record.subscription === undefined
                : record.audience === audience &&
                  JsonValue.equals(
                      record.subscription ?? null,
                      ReplicaSet.subscribed(subscription),
                  );

        return (
            isSubscribed &&
            JsonValue.equals(record.layouts, layouts) &&
            JsonValue.equals(record.tables, [...this.#replicated.keys()]) &&
            JsonValue.equals(record.living, ReplicaSet.sortedLiving(this.#living()))
        );
    }

    /** Build the record a completed run leaves: its registration, position and subscription. */
    #recorded(
        record: ReplicaRecord | undefined,
        page: Page,
        position: ReplicaPosition,
        layouts: Layouts,
        options: ApplyOptions,
    ): ReplicaRecord {
        const { subscription, audience } = options;

        return {
            name: this.name,
            scope: this.scope,
            scopes: page.scopes ?? record?.scopes ?? null,
            subjects: page.subjects ?? record?.subjects ?? null,
            replicas: page.replicas ?? record?.replicas ?? null,
            access: page.access ?? record?.access ?? null,
            layouts,
            tables: [...this.#replicated.keys()],
            living: this.#living(),
            ...position,
            subscription:
                subscription === undefined
                    ? record?.subscription
                    : ReplicaSet.subscribed(subscription),
            audience: subscription === undefined ? record?.audience : audience,
        };
    }

    /** Read a record's source position, absent before a snapshot or after a kept table's change. */
    #recordedPosition(
        record: Pick<ReplicaRecord, "log" | "epoch" | "sequence" | "layouts"> | undefined,
        layouts: Layouts,
    ): LogPosition | undefined {
        return record === undefined ||
            record.log === null ||
            record.epoch === null ||
            record.sequence === null ||
            !ReplicaSet.isLaidOut(record.layouts, layouts)
            ? undefined
            : { log: record.log, epoch: record.epoch, sequence: record.sequence };
    }

    /** Describe the replica's position, layout, queries and staged pages. */
    async inspect(database: DatabaseConnection): Promise<ReplicaInspection> {
        // read the record, its subscription, staged pages and groups
        const row = await this.#record(database);
        const subscription = row?.subscription;
        const [staged] = await database
            .select({ pages: count() })
            .from(replicaPage)
            .where(this.#match(replicaPage));
        const [results] = await database
            .select({ groups: count() })
            .from(replicaResult)
            .where(this.#match(replicaResult));
        if (staged === undefined || results === undefined) {
            throw new TypeError("a count read returned no row");
        }

        return {
            name: this.name,
            scope: this.scope,
            ...(row === undefined ? {} : ReplicaRecord.positions(row)),
            isLaidOut: ReplicaSet.isLaidOut(row?.layouts ?? null, await this.#layouts(database)),
            ...(subscription === undefined ? {} : { subscription }),
            staged: staged.pages,
            results: results.groups,
            gaps: await this.#gaps(database),
        };
    }

    /** Report whether another replica has the same tables. */
    hasTablesOf(other: Replica): boolean {
        return (
            this.tables.length === other.tables.length &&
            this.tables.every((table, index) => table === other.tables[index])
        );
    }

    /** Read the subscription of the replica's last completed run, if any. */
    async subscribed(database: DatabaseConnection): Promise<SubscriptionRecord | undefined> {
        return (await this.#record(database))?.subscription;
    }

    /** Resume a subscription from the replica: from its position, as a reshape, or by snapshot. */
    async resume(
        database: DatabaseConnection,
        subscription?: SubscriptionRecord,
    ): Promise<Resumption> {
        // snapshot immediately when the replica has never recorded a position
        const record = await this.#record(database);
        if (record === undefined) {
            return { origin: (await database.log.position()).log };
        }

        // read the recorded position, the subscription it reflects and whether the replica gained tables since
        const after = this.#recordedPosition(record, await this.#layouts(database));
        const reflected = record.subscription;
        const isGrown = this.tables.some((table) => !record.tables.includes(table[TABLE].sqlName));
        const origin = (await database.log.position()).log;
        const subscribed =
            subscription === undefined ? undefined : ReplicaSet.subscribed(subscription);

        // compare the subscription with the reflected one apart from its parameters
        const isOther =
            subscribed !== undefined &&
            (reflected === undefined ||
                !JsonValue.equals(
                    { ...reflected, parameters: null },
                    { ...subscribed, parameters: null },
                ));

        // snapshot without a position, or for another subscription than the reflected one
        const access = record?.access ?? undefined;
        const decided = access === undefined ? {} : { access };
        if (after === undefined || isOther) {
            return { origin };
        }
        // reshape from the reflected parameters, whose source sends what the subscribed ones add,
        //  logging the parameters that changed
        else if (
            subscribed !== undefined &&
            reflected !== undefined &&
            !JsonValue.equals(reflected.parameters, subscribed.parameters)
        ) {
            this.#logReshaped(database, reflected.parameters, subscribed.parameters);

            return { after, previous: reflected.parameters, ...decided, origin };
        }
        // resume from the position, unless the replica gained tables its parameters never sent
        else {
            return isGrown ? { origin } : { after, ...decided, origin };
        }
    }

    /** Read the replica's scope chain, nearest first: only its scope until its source sends it. */
    async chain(database: DatabaseConnection): Promise<readonly string[]> {
        const registered = await new ReplicaSet(database).registration(this.name, this.scope);

        return registered?.scopes ?? [this.scope];
    }

    /** Read the replicas of other scopes the source reads the queries in: none until sent. */
    async replicas(database: DatabaseConnection): Promise<readonly ReplicaTables[]> {
        const registered = await new ReplicaSet(database).registration(this.name, this.scope);

        return registered?.replicas ?? [];
    }

    /** Read the subjects the replica's rows are decided for: none until its source sends them. */
    async subjects(database: DatabaseConnection): Promise<readonly Subject[]> {
        const registered = await new ReplicaSet(database).registration(this.name, this.scope);

        return registered?.subjects ?? [];
    }

    /** Read a query's rows from the replica, predictions included. */
    async rows(
        database: DatabaseConnection,
        name: string,
        query: Omit<Query, "scopes">,
        prediction?: Prediction,
    ): Promise<readonly Item[]> {
        // run the query over the replica at its latest position
        const dataflow = new Dataflow(
            { [name]: { ...query, scopes: [this.scope] } },
            {
                audience: EVERYONE,
                database,
                upstream: this.upstream(database, prediction),
                changesThrough: Dataflow.changesThrough(database),
                isMaterialized: true,
            },
        );
        await dataflow.load(await Run.latest(database, EVERYONE));

        return dataflow.read(name);
    }

    /** Read an aggregate query's groups from the replica, predictions included. */
    async results(
        database: DatabaseConnection,
        name: string,
        query: Omit<Query, "scopes">,
        prediction?: Prediction,
    ): Promise<AggregateGroup[]> {
        const node = new Node(name, { ...query, scopes: [this.scope] }, [this.scope]);
        const groups = await this.#groups(database, node, prediction);

        return groups.map(({ group, values }) => ({ group, values }));
    }

    /** Measure relations and aggregates through the source's groups, predictions included. */
    upstream(database: DatabaseConnection, prediction: Prediction | undefined): Upstream {
        return {
            watches: [{ table: replicaResult, scopes: [this.scope] }],
            groups: (node) => this.#groups(database, node, prediction),
            group: (change) => {
                // skip changes of other replicas' groups
                const row = Change.image(change);
                if (
                    change.table !== replicaResult ||
                    row["name"] !== this.name ||
                    row["scope"] !== this.scope
                ) {
                    return undefined;
                }

                // read the group's query and values
                const query = row["query"];
                const group = row["group"];
                if (typeof query !== "string" || typeof group !== "string") {
                    throw new TypeError("a retained group is missing its query or values");
                }

                return { query, group: GroupValues.parse(JSON.parse(group)) };
            },
        };
    }

    /** Read a node's source groups with the uncounted predictions. */
    async #groups(
        database: DatabaseConnection,
        node: Node,
        prediction: Prediction | undefined,
    ): Promise<Group[]> {
        // read the source groups
        const rows = await new ReplicaSet(database).results(this.name, this.scope, node.name);
        const groups = new Map<string, GroupPrediction>(
            rows.map((row) => [
                row.key,
                {
                    group: row.group,
                    values: { ...row.values },
                    rows: row.rows,
                    averages: { ...row.averages },
                },
            ]),
        );

        // decide the predicted images of the node's table
        const table = node.table[TABLE].sqlName;
        const predicted = (
            prediction === undefined ? [] : await prediction.predicted(database)
        ).filter((change) => change.table[TABLE].sqlName === table);
        const images = predicted.flatMap(({ before, after }) => [
            ...(before === null ? [] : [{ image: before, sign: -1 as const }]),
            ...(after === null ? [] : [{ image: after, sign: 1 as const }]),
        ]);
        if (images.length > 0) {
            const run = await Run.latest(database, EVERYONE);
            const filter = new Filter(node, new Trace(this.upstream(database, prediction)));
            const candidates = new Set(
                await filter.prepare(
                    images.map(({ image }) => image),
                    run,
                ),
            );

            // add the candidates to their groups
            for (const { image, sign } of images) {
                if (candidates.has(image)) {
                    Replica.#predictGroups(node, groups, filter.resolve(image, run), sign);
                }
            }
        }

        return [...groups.values()].filter((group) => group.rows > 0);
    }

    /** Turn the replicated rows into the database's local rows. */
    async promote(transaction: Transaction): Promise<void> {
        // require a complete replica
        const key = { name: this.name, scope: this.scope };
        const registration = await transaction.read(replica).findFirst({ where: key });
        const position = await transaction.read(replicaPosition).findFirst({ where: key });
        const layouts = await this.#layouts(transaction.database);
        if (
            registration === undefined ||
            position === undefined ||
            this.#recordedPosition({ ...position, layouts: registration.layouts }, layouts) ===
                undefined
        ) {
            throw SyncError.of(
                "REPLICA_UNAVAILABLE",
                `replica of '${this.scope}' is unavailable: missing position yet`,
            );
        }

        // drop the replica's records now
        const subscription = await transaction.read(replicaSubscription).findFirst({ where: key });
        await transaction.write({ table: replica, before: registration, after: null });
        if (subscription !== undefined) {
            await transaction.write({
                table: replicaSubscription,
                before: subscription,
                after: null,
            });
        }
        await transaction.write({ table: replicaPosition, before: position, after: null });

        // drop the rows of what it stores, so the transaction finds its scopes copied by no replica
        for (const row of await transaction.read(replicaScope).findMany({ where: key })) {
            await transaction.write({ table: replicaScope, before: row, after: null });
        }

        // drop every replica's keys of the scope rows it copied in this transaction
        const scopes = scopeTable[TABLE].sqlName;
        const copied = await transaction
            .read(replicaKey)
            .findMany({ where: { ...key, table: scopes } });
        const shared = await transaction.read(replicaKey).findMany({
            where: { table: scopes, key: { in: copied.map((row) => row.key) } },
        });
        for (const row of shared) {
            await transaction.write({ table: replicaKey, before: row, after: null });
        }

        // drop the rest on commit
        transaction.record(
            async (database) =>
                await database.transaction(async (dropping) => {
                    // drop its pages and results
                    await dropping.delete(replicaPage).where(this.#match(replicaPage));
                    await dropping.delete(replicaResult).where(this.#match(replicaResult));
                    await dropping.delete(replicaGap).where(this.#match(replicaGap));

                    // drop every replica's keys of its rows, then its keys of tables it retired
                    const tables = this.tables.filter((each) => each[TABLE].sqlName !== scopes);
                    for (const table of tables) {
                        await this.#release(dropping, table);
                    }
                    await dropping.delete(replicaKey).where(this.#match(replicaKey));
                }),
        );
    }

    /** Drop every replica's keys of the rows this replica promoted in a table. */
    async #release(database: DatabaseConnection, table: Table): Promise<void> {
        // delete each batch of its keys with the other replicas' keys of the same rows
        const name = table[TABLE].sqlName;
        let keys = await this.#keys(database, table);
        while (keys.length > 0) {
            await database
                .delete(replicaKey)
                .where(and(eq(replicaKey.table, name), inArray(replicaKey.key, keys)));
            keys = await this.#keys(database, table);
        }
    }

    /** Record the replica before its first snapshot, with the subscription it follows, if any. */
    async register(database: DatabaseConnection, options: RegisterOptions = {}): Promise<void> {
        // leave a replica recorded already with a subscription, or without one to record
        const { subscription, audience } = options;
        const record = await this.#record(database);
        if (
            record !== undefined &&
            (subscription === undefined || record.subscription !== undefined)
        ) {
            return;
        }

        // record it, its subscription and its unset position in one transaction
        await database.transaction(async (transaction) => {
            // record the replica, and the subscription it follows if any
            const key = { name: this.name, scope: this.scope };
            await transaction
                .insert(replica)
                .values({ ...key, tables: [...this.#replicated.keys()] })
                .onConflictDoNothing();
            if (record === undefined) {
                await this.#writeLiving(transaction, undefined);
            }
            if (subscription !== undefined) {
                await transaction
                    .insert(replicaSubscription)
                    .values(
                        ReplicaSet.subscriptionColumns(
                            key,
                            subscription,
                            audience,
                            options.direction,
                        ),
                    )
                    .onConflictDoNothing();
            }
            const unpositioned = {
                ...key,
                log: null,
                epoch: null,
                sequence: null,
            };
            await transaction.insert(replicaPosition).values(unpositioned).onConflictDoNothing();
        });
    }

    /** Drop a replica, and delete or store the rows no other replica has. */
    static async drop(
        database: DatabaseConnection,
        { name, scope, tables }: Pick<Replica, "name" | "scope" | "tables">,
        { isHome, storageClock }: Pick<ApplyOptions, "isHome" | "storageClock">,
    ): Promise<void> {
        // drop it in one serialized transaction, in its span
        const dropped = new Replica({ name, scope, tables });
        const attributes = { "destack.replica.name": name, "destack.replica.scope": scope };
        await dropped.#scope(database).span("destack.replica.drop", attributes, () =>
            database.state.serialize(() =>
                database.transaction(
                    async (transaction) => {
                        await transaction.log.asReplica(async () => {
                            // store the rows for offline use
                            const record = await dropped.#record(transaction);
                            const retired = dropped.#retired(transaction, record);
                            if (storageClock !== undefined) {
                                const every = [...new Set([...retired, ...tables])];
                                await dropped.#storeAll(transaction, every, storageClock);
                            }

                            // remove every row of the replica
                            await dropped.#excludeAll(transaction, retired, isHome);
                            await dropped.#excludeAll(transaction, tables, isHome);

                            // forget the groups, staged pages and record
                            await transaction
                                .delete(replicaResult)
                                .where(dropped.#match(replicaResult));
                            await transaction.delete(replicaGap).where(dropped.#match(replicaGap));
                            await transaction
                                .delete(replicaPage)
                                .where(dropped.#match(replicaPage));
                            await transaction
                                .delete(replicaPosition)
                                .where(dropped.#match(replicaPosition));
                            await transaction
                                .delete(replicaSubscription)
                                .where(dropped.#match(replicaSubscription));
                            await transaction
                                .delete(replicaScope)
                                .where(dropped.#match(replicaScope));
                            await transaction.delete(replica).where(dropped.#match(replica));
                        });
                    },
                    { constraints: "deferred" },
                ),
            ),
        );

        // forget the dropped rows' mark, so nothing reads the replica live until it is followed again
        database.tracker.unmark(ReplicaSet.owner(name, scope));
    }

    /** Delete the rows stored at one time. */
    static async dropStored(
        database: DatabaseConnection,
        { name, scope }: Pick<Replica, "name" | "scope">,
        options: Pick<ApplyOptions, "isHome">,
    ): Promise<void> {
        // read the tables of the rows
        const rows = await database
            .selectDistinct({ table: replicaKey.table })
            .from(replicaKey)
            .where(and(eq(replicaKey.name, name), eq(replicaKey.scope, scope)));
        const names = new Set(rows.map((row) => row.table));
        const tables = database.tables.filter((table) => names.has(table[TABLE].sqlName));

        // delete the rows
        await Replica.drop(database, { name, scope, tables }, options);
    }

    /** Delete some stored rows of a table. */
    static async discard(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
        { isHome }: Pick<ApplyOptions, "isHome">,
    ): Promise<void> {
        await database.state.serialize(() =>
            database.transaction(async (transaction) => {
                // delete the rows in batches, by the time of storage
                await transaction.log.asReplica(async () => {
                    for (let start = 0; start < keys.length; start += PRUNE_BATCH) {
                        const batch = keys.slice(start, start + PRUNE_BATCH);
                        const times = await transaction
                            .selectDistinct({ name: replicaKey.name, scope: replicaKey.scope })
                            .from(replicaKey)
                            .where(
                                and(
                                    ReplicaSet.isStored(),
                                    eq(replicaKey.table, table[TABLE].sqlName),
                                    inArray(replicaKey.key, batch),
                                ),
                            );
                        for (const time of times) {
                            const stored = new Replica({ ...time, tables: [table] });
                            await stored.#exclude(transaction, table, batch, isHome);
                        }
                    }
                });
            }),
        );
    }

    /** Drop every recorded replica in a database, preserving owned local rows. */
    static async dropAll(
        database: DatabaseConnection,
        options: Pick<ApplyOptions, "isHome">,
    ): Promise<void> {
        // read the recorded replicas
        const recorded = await database
            .select({ name: replica.name, scope: replica.scope, tables: replica.tables })
            .from(replica);

        // refuse an undeclared table that exists in this database, whose followed rows would stay as owned ones
        const declared = new Set(database.tables.map((table) => table[TABLE].sqlName));
        const existingRows =
            database.dialect === "sqlite"
                ? await database.all(sql`SELECT name FROM sqlite_schema WHERE type = 'table'`)
                : await database.all(
                      sql`SELECT c.relname AS name
                          FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
                          WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_namespace'::regclass
                              AND d.refobjid = ${database.state.schema ?? null}::regnamespace AND c.relkind IN ('r', 'p')`,
                  );
        const existing = new Set(
            existingRows
                .map((row) => row["name"])
                .filter((name): name is string => typeof name === "string"),
        );
        for (const { name, scope, tables } of recorded) {
            const undeclared = tables.find((table) => existing.has(table) && !declared.has(table));
            if (undeclared !== undefined) {
                throw DatabaseError.of(
                    "DATABASE_BROKEN",
                    `cannot drop replica '${name}' of '${scope}': table '${undeclared}' is undeclared`,
                );
            }
        }

        // drop each replica
        for (const { name, scope } of recorded) {
            await Replica.drop(database, { name, scope, tables: [] }, options);
        }
    }

    /** Receive one page of a stream: buffer or spill it, or apply the run it completes. */
    async #receive(
        database: DatabaseConnection,
        page: Page,
        options: ApplyOptions,
        progress: ApplyProgress,
    ): Promise<ApplyProgress> {
        // take the apply's progress so far
        let { pages, rows, spilled, mutations, isSnapshot, parameters, record, reached } = progress;
        const attributed = {
            "destack.replica.name": this.name,
            "destack.replica.scope": this.scope,
        };

        // register the parameters a reshaped stream reflects from this page on
        parameters = page.parameters ?? parameters;
        const reflected: ApplyOptions =
            options.subscription === undefined || parameters === undefined
                ? options
                : { ...options, subscription: { ...options.subscription, parameters } };

        // drop buffered and spilled pages a snapshot replaces
        if (page.reset && (pages.length > 0 || spilled > 0)) {
            if (spilled > 0) {
                await database.transaction(
                    async (transaction) =>
                        await transaction.delete(replicaPage).where(this.#match(replicaPage)),
                );
            }
            pages = [];
            rows = 0;
            spilled = 0;
            mutations = [];
        }
        if (pages.length === 0 && spilled === 0) {
            isSnapshot = page.reset;
        }

        // collect the mutations the run confirms
        mutations = [...mutations, ...(page.mutations ?? [])];

        // apply the run a page completes in its span, timed by whether it is a snapshot
        if (page.complete) {
            const run: Stage = { pages, spilled, isSnapshot };
            const completing =
                mutations.length === 0 ? page : { ...page, mutations: [...mutations] };
            const kind = { "destack.replica.snapshot": isSnapshot };
            const recorded = record;
            const active =
                options.reshape !== undefined && reflected.subscription !== undefined
                    ? options.reshape(reflected.subscription)
                    : this;
            ({ position: reached, record } = await active
                .#scope(database)
                .span(
                    "destack.replica.apply",
                    { ...attributed, ...kind, "destack.replica.pages": pages.length + spilled + 1 },
                    () => active.#complete(database, completing, run, recorded, reflected),
                    { duration: { attributes: kind } },
                ));

            // announce the run's home position at once
            const home = active.#home(reached);
            if (home !== undefined) {
                new ReplicaSet(database).mark(active, home);
            }
            pages = [];
            rows = 0;
            spilled = 0;
            mutations = [];
        }
        // buffer an incomplete page in memory while the run fits within the memory budget
        else if (spilled === 0 && rows + page.changes.length <= STAGED_MEMORY_ROWS) {
            pages = [...pages, page];
            rows += page.changes.length;
        }
        // spill buffered pages and this page to the stage table once the run exceeds the budget
        else {
            const batch = [...pages, page];
            const start = spilled;
            await this.#scope(database).span("destack.replica.stage", attributed, () =>
                database.transaction(async (transaction) => {
                    if (start === 0) {
                        await transaction.delete(replicaPage).where(this.#match(replicaPage));
                    }
                    await transaction.insert(replicaPage).values(
                        batch.map((stagedPage, offset) => ({
                            name: this.name,
                            scope: this.scope,
                            index: start + offset,
                            page: stagedPage,
                        })),
                    );
                }),
            );
            pages = [];
            rows = 0;
            spilled += batch.length;
        }

        return { pages, rows, spilled, mutations, isSnapshot, parameters, record, reached };
    }

    /** Apply one stream of pages, staging each run until it completes. */
    async *apply(
        database: DatabaseConnection,
        pages: AsyncIterable<Page> | Iterable<Page>,
        options: ApplyOptions,
    ): AsyncGenerator<Page> {
        // start at the record, staging nothing yet
        const { telemetry } = database.state.environment;
        let progress: ApplyProgress = {
            pages: [],
            rows: 0,
            spilled: 0,
            mutations: [],
            isSnapshot: false,
            parameters: options.subscription?.parameters,
            record: await this.#record(database),
            reached: undefined,
        };
        const attributed = {
            "destack.replica.name": this.name,
            "destack.replica.scope": this.scope,
        };
        for await (const page of pages) {
            // move past a bare page continuing this stream's run in memory, unless it may settle a prediction
            const received = progress;
            const { reached, record } = received;
            const staged = received.pages.length + received.spilled;
            if (
                page.complete &&
                reached !== undefined &&
                record !== undefined &&
                Replica.#isBeat(page, staged, reached, record) &&
                !(await Replica.#isPredicting(database, options.prediction))
            ) {
                const before = this.#home(reached);
                const beaten = Replica.#beat(page, reached);
                const home = this.#home(beaten);
                progress = { ...received, reached: beaten };

                // refresh an unmoved home position with the next heartbeat
                if (home !== undefined && before !== undefined && LogPosition.same(home, before)) {
                    new ReplicaSet(database).refresh(this, home);
                }
                // announce a moved one at once
                else if (home !== undefined) {
                    new ReplicaSet(database).mark(this, home);
                }
            }
            // receive any other page in a span of its own, linked to the span following the source
            else {
                progress = await Telemetry.detach(telemetry, (links) =>
                    this.#scope(database).span(
                        "destack.replica.receive",
                        { ...attributed, "destack.replica.changes": page.changes.length },
                        () => this.#receive(database, page, options, received),
                        { links },
                    ),
                );
            }
            yield page;
        }
    }

    /** Apply a source's pages until aborted, resuming each stream ending where the replica is. */
    async follow(
        database: DatabaseConnection,
        source: (
            from: Resumption,
            signal: AbortSignal,
            subscription: Subscription | undefined,
        ) => AsyncIterable<Page>,
        signal: AbortSignal,
        options: ApplyOptions<Subscription> & {
            /** Report the replica caught up, once per follow at its first full page. */
            readonly synced: () => void;
            /** Take each applied page, such as for the events it brings. */
            readonly received?: (page: Page) => Promise<void>;
            /** End a stream silent for twice this lag, in milliseconds, to resume it. */
            readonly lag?: number;
            /** Wait until a dormant source is ready to stream before arming silence. */
            readonly wait?: (
                from: Resumption,
                signal: AbortSignal,
                subscription: Subscription | undefined,
            ) => Promise<void>;
            /** The network whose return ends a wait to resume. */
            readonly network: Pick<Network, "online">;
        },
    ): Promise<void> {
        // log the follow's start
        const followed = {
            "destack.replica.name": this.name,
            "destack.replica.scope": this.scope,
            "db.namespace": database.state.name,
        };
        this.#scope(database).log.info("destack.replica.followed", followed);
        new ReplicaSet(database).resume(this);

        // apply each stream from where the replica is until aborted, ending a silent one to resume
        await this.register(database, options);
        let silent = new AbortController();
        const ended = new AbortController();
        const silence = this.#silence(
            database,
            options.lag,
            AbortSignal.any([signal, ended.signal]),
            () =>
                silent.abort(
                    new DOMException("the stream sent no page for two lags", "AbortError"),
                ),
        );
        let isSynced = false;
        const { clock } = database.state;

        // build the replica over the current subscription and types
        const build = (): Replica => {
            const { reshape, subscription } = options;

            return reshape === undefined || subscription === undefined
                ? this
                : reshape(subscription);
        };

        // wait longer after each lapse, refusal and loss in a row
        const lapses = new Backoff(LAPSE_RETRY, clock, options.network, (failures) =>
            RetryPolicy.draw(`${this.name} ${this.scope} ${failures}`),
        );
        const refusals = new Backoff(REFUSAL_RETRY, clock, options.network, (failures) =>
            RetryPolicy.draw(`${this.name} ${this.scope} refused ${failures}`),
        );
        const losses = new Backoff(OUTAGE_RETRY, clock, options.network, (failures) =>
            RetryPolicy.draw(`${this.name} ${this.scope} lost ${failures}`),
        );
        const downs = new Backoff(DOWN_RETRY, clock, options.network, (failures) =>
            RetryPolicy.draw(`${this.name} ${this.scope} down ${failures}`),
        );
        let changes = 0;
        const tables: Record<string, number> = {};
        let replicas: readonly ReplicaTables[] = [];
        try {
            while (!signal.aborted) {
                let isReceived = false;
                const start = clock.now();
                let end:
                    | { readonly kind: "ended" | "lapsed" | "stopped" }
                    | { readonly kind: "lost" | "refused"; readonly failure: Failure } = {
                    kind: "ended",
                };
                silent = new AbortController();
                const streaming = AbortSignal.any([signal, silent.signal]);

                // take the subscription once, so the stream opens and records the same parameters
                const { subscription } = options;
                const active = build();
                const { telemetry } = database.state.environment;
                const from = await Telemetry.detach(telemetry, (links) =>
                    active.#scope(database).span(
                        "destack.replica.resume",
                        {
                            "destack.replica.name": this.name,
                            "destack.replica.scope": this.scope,
                        },
                        () => active.resume(database, subscription),
                        { links },
                    ),
                );
                const pending =
                    options.prediction === undefined
                        ? []
                        : (await options.prediction.inspect(database)).pending;
                const resumed: Resumption = pending.length === 0 ? from : { ...from, pending };

                // wait for a dormant source before arming silence or opening the stream
                if (options.wait !== undefined) {
                    try {
                        await options.wait(resumed, signal, subscription);
                    } catch (error) {
                        if (signal.aborted && error === signal.reason) {
                            break;
                        }
                        throw error;
                    }
                    if (signal.aborted) {
                        break;
                    }
                }
                const latest = options.subscription;
                const openedActive = build();
                const pages = source(resumed, streaming, latest);
                const opened =
                    latest === undefined ? options : { ...options, subscription: latest };
                silence();
                try {
                    for await (const page of openedActive.apply(database, pages, opened)) {
                        // count the rows the stream brings until the replica synced
                        isReceived = true;
                        silence();
                        await options.received?.(page);
                        changes += page.changes.length;
                        for (const change of page.changes) {
                            tables[change.table] = (tables[change.table] ?? 0) + 1;
                        }
                        replicas = page.replicas ?? replicas;

                        // report the replica synced at its first complete page, logging the rows it took
                        if (page.complete && !isSynced) {
                            isSynced = true;
                            options.synced();
                            this.#scope(database).log.info("destack.replica.synced", {
                                "destack.replica.name": this.name,
                                "destack.replica.scope": this.scope,
                                "destack.replica.changes": changes,
                                "destack.replica.tables": canonicalize(tables),
                                "destack.replica.replicas": canonicalize(replicas),
                            });
                        }
                    }
                } catch (error) {
                    const failure = Failure.of(error);
                    const isAborted = signal.aborted && error === signal.reason;
                    const isSilent = silent.signal.aborted && !signal.aborted;
                    const isOpen = !signal.aborted && !silent.signal.aborted;
                    const isCancelled = isOpen && Failure.condition(failure) === "CANCELLED";

                    // wait out a refusal that ends without this follower
                    if (
                        SyncError.is(error, "FOLLOWER_UNAUTHENTICATED") ||
                        SyncError.is(error, "MESSAGE_INVALID")
                    ) {
                        end = { kind: "refused", failure };
                    }
                    // resume from the replica's position once the source dropped, stopped or is unavailable
                    else if (
                        SyncError.is(error, "CONNECTION_UNAVAILABLE") ||
                        isCancelled ||
                        Failure.isTransient(failure)
                    ) {
                        end = { kind: "lost", failure };
                    }
                    // resume with a fresh credential once the source refused the lapsed one
                    else if (SyncError.is(error, "CREDENTIAL_UNAUTHENTICATED")) {
                        end = { kind: "lapsed" };
                    }
                    // end quietly on this follow's own abort or a silent stream's
                    else if (isAborted || isSilent) {
                        end = { kind: "stopped" };
                    }
                    // fail on anything else
                    else {
                        throw error;
                    }
                }

                // resume a stream ended for its silence like one that delivered pages, warning of it
                const isSilenced = silent.signal.aborted && !signal.aborted;
                if (isSilenced) {
                    this.#scope(database).log.warn("destack.replica.silenced", {
                        "destack.replica.name": this.name,
                        "destack.replica.scope": this.scope,
                        "destack.replica.received": isReceived,
                    });
                }
                isReceived ||= isSilenced;

                // resume at once on tables that changed before any page
                if (end.kind === "ended" && !isReceived && !openedActive.hasTablesOf(build())) {
                    continue;
                }
                // back off a refused follower, warning once
                else if (end.kind === "refused") {
                    refusals.fail();
                    if (refusals.failures === 1) {
                        this.#scope(database).log.warn("destack.replica.refused", {
                            "destack.replica.name": this.name,
                            "destack.replica.scope": this.scope,
                            ...Failure.attributes(end.failure),
                        });
                    }
                    await refusals.wait(signal);
                }
                // resume a restored follow at once, logging it
                else if (isReceived && clock.now() - start >= RESTORE_MILLISECONDS) {
                    if (refusals.failures + losses.failures + downs.failures > 0) {
                        this.#scope(database).log.info("destack.replica.restored", {
                            "destack.replica.name": this.name,
                            "destack.replica.scope": this.scope,
                        });
                    }

                    // forget the failures
                    lapses.reset();
                    refusals.reset();
                    losses.reset();
                    downs.reset();
                }
                // refuse an empty ended or stopped stream
                else if (
                    !isReceived &&
                    end.kind !== "lost" &&
                    end.kind !== "lapsed" &&
                    !signal.aborted
                ) {
                    throw SyncError.of(
                        "SOURCE_UNREACHABLE",
                        `could not read a page from the source of '${this.scope}' before the stream ended`,
                    );
                }
                // back off an empty lapsed stream
                else if (!isReceived && end.kind === "lapsed") {
                    const isRetried = lapses.fail();

                    // fail once every fresh credential lapses
                    if (!isRetried) {
                        throw SyncError.of(
                            "CREDENTIAL_UNAUTHENTICATED",
                            `authentication required: the source of '${this.scope}' lapsed fresh credentials before any page after ${lapses.failures} attempts`,
                        );
                    }
                    await lapses.wait(signal);
                }
                // back off any other brief stream, logging its first loss
                else if (!signal.aborted) {
                    const isDown = end.kind === "lost" && Replica.#isDown(end.failure);
                    const waits = isDown ? downs : losses;
                    waits.fail();
                    if (losses.failures + downs.failures === 1) {
                        const isStated =
                            end.kind !== "lost" || end.failure.retryAfter !== undefined;
                        const level = isStated ? "info" : "warn";
                        this.#scope(database).log[level]("destack.replica.lost", {
                            "destack.replica.name": this.name,
                            "destack.replica.scope": this.scope,
                            "error.message":
                                end.kind === "lost"
                                    ? end.failure.message
                                    : "the source ended the stream early",
                        });
                    }
                    await waits.wait(signal);
                }
            }
        } catch (error) {
            // log a follow stopped by its signal
            if (signal.aborted) {
                this.#scope(database).log.info("destack.replica.unfollowed", {
                    ...followed,
                    "destack.replica.reason": Failure.of(signal.reason).message,
                });
            }
            // mark and log a failed follow with its failure and stack
            else {
                new ReplicaSet(database).fail(this, Failure.of(error));
                this.#scope(database).log.warn("destack.replica.unfollowed", {
                    ...followed,
                    "error.message": Failure.of(error).message,
                    ...exceptionAttributes(error, true),
                });
            }
            throw error;
        } finally {
            // stop the silence timer when the follow ends, also when it fails
            ended.abort();
        }

        // log the follow's stop and its reason
        const reason: unknown = signal.reason;
        this.#scope(database).log.info("destack.replica.unfollowed", {
            ...followed,
            "destack.replica.reason": Failure.of(reason).message,
        });
    }

    /** Read the replica's telemetry scope from its database's environment. */
    #scope(database: DatabaseConnection): TelemetryScope {
        return TelemetryScope.of(import.meta.destack.package, database.state.environment.telemetry);
    }

    /** Arm the silence ending a stream without a page for two lags, rearmed at each page. */
    #silence(
        database: DatabaseConnection,
        lag: number | undefined,
        signal: AbortSignal,
        silent: () => void,
    ): () => void {
        // end nothing without a lag
        if (lag === undefined) {
            return () => {};
        }

        // replace the armed silence at each stream start and page, a timer cheaper to stop than a sleep's signal
        const { clock } = database.state;
        let timer: number | undefined;
        signal.addEventListener("abort", () => clock.clearTimeout(timer), { once: true });

        return () => {
            clock.clearTimeout(timer);
            timer = signal.aborted ? undefined : clock.setTimeout(silent, lag * SILENT_LAGS);
        };
    }

    /** Apply a run's pages in one transaction around confirmed or rebased predictions. */
    async #complete(
        database: DatabaseConnection,
        page: Page,
        run: Stage,
        record: ReplicaRecord | undefined,
        options: ApplyOptions,
    ): Promise<{ readonly position: ReplicaPosition; readonly record: ReplicaRecord }> {
        // apply after the database's earlier serialized work
        const completed = await database.state.serialize(() =>
            database.transaction(
                async (transaction) => {
                    // require a recorded position outside a snapshot
                    const layouts = await this.#layouts(transaction);
                    const recorded = this.#recordedPosition(record, layouts);
                    if (!run.isSnapshot && recorded === undefined) {
                        throw SyncError.of(
                            "REPLICA_UNAVAILABLE",
                            `replica of '${this.scope}' is unavailable: missing snapshot of its tables`,
                        );
                    }

                    // require its log and epoch
                    const isContinued =
                        recorded?.log === page.position.log &&
                        recorded.epoch === page.position.epoch;
                    if (!run.isSnapshot && recorded !== undefined && !isContinued) {
                        throw DatabaseError.of(
                            "EPOCH_CONFLICT",
                            `cannot apply page of log '${page.position.log}' epoch ${page.position.epoch}: does not continue the replica of log '${recorded.log}' epoch ${recorded.epoch}`,
                        );
                    }

                    // try confirming a single incremental page in place before falling back to a rebase
                    const { prediction } = options;
                    const home = page.origin ?? page.position;
                    const isSingle =
                        !run.isSnapshot &&
                        run.pages.length === 0 &&
                        run.spilled === 0 &&
                        (page.results ?? []).length === 0;
                    const confirmed: Confirmation | undefined =
                        prediction !== undefined && isSingle
                            ? await prediction.confirm(transaction, page, this, this.tables, home)
                            : undefined;
                    const reason =
                        prediction === undefined
                            ? undefined
                            : await Replica.#rebaseReason(
                                  transaction,
                                  page,
                                  run,
                                  prediction,
                                  confirmed,
                              );

                    // write a run's rows and position, skipping row writes when every update already matched in place
                    const retired = this.#retired(transaction, record);
                    const isRegistered = this.#isRegistered(record, layouts, page, options);
                    const isConfirmedUpdates =
                        confirmed?.kind === "confirmed" &&
                        confirmed.isExact === true &&
                        page.changes.every(
                            (change) =>
                                change.operation === "update" &&
                                (change.concealed === undefined || change.concealed.length === 0) &&
                                change.table !== replicaPosition[TABLE].sqlName,
                        );
                    const isWritten =
                        reason !== undefined ||
                        run.isSnapshot ||
                        run.pages.length > 0 ||
                        run.spilled > 0 ||
                        (!isConfirmedUpdates && page.changes.length > 0) ||
                        (page.results ?? []).length > 0 ||
                        retired.length > 0 ||
                        !isRegistered;
                    const write = async (isChanged?: ChangeCheck): Promise<ReplicaPosition> => {
                        // write the run's rows as a replica when anything changed
                        const relayed = isWritten
                            ? await transaction.log.asReplica(() =>
                                  this.#writeRun(transaction, page, run, record, {
                                      ...options,
                                      ...(isChanged === undefined ? {} : { isChanged }),
                                  }),
                              )
                            : undefined;

                        // record the watermarks the page follows
                        if (page.after !== undefined) {
                            transaction.log.attribute(null, page.after);
                        }

                        // record the position of a run without rows, unless the record has it
                        const origin = page.origin ?? relayed;
                        const position = Replica.#position(page, run, record, origin);
                        if (!isWritten && !ReplicaRecord.isAt(record, position)) {
                            await transaction.log.asReplica(() =>
                                this.#writePosition(transaction, position),
                            );
                        }

                        return position;
                    };

                    // run the write directly when confirmed or unpredicted, else inside prediction.rebase
                    let position: ReplicaPosition;
                    let origins: ReadonlyMap<string, readonly string[]> =
                        confirmed?.origins ?? new Map();
                    let settled: readonly string[] =
                        confirmed?.kind === "confirmed" ? confirmed.ids : [];
                    if (reason !== undefined && prediction !== undefined) {
                        const rebaseOptions =
                            confirmed === undefined && page.mutations !== undefined
                                ? { reason, mutations: page.mutations, home }
                                : { reason };
                        const rebased = await prediction.rebase(transaction, write, rebaseOptions);
                        position = rebased.result;
                        if (rebased.origins.size > 0) {
                            origins = rebased.origins;
                        }
                        settled = rebased.dropped;
                    } else {
                        position = await write();
                    }

                    return {
                        position,
                        record: this.#recorded(record, page, position, layouts, options),
                        origins,
                        settled,
                    };
                },
                { constraints: "deferred" },
            ),
        );

        // notify a relay of confirmed mutations grouped by origin after commit
        if (completed.origins.size > 0) {
            options.confirmed?.(completed.origins);
        }
        if (completed.settled.length > 0) {
            options.prediction?.notifySettled(completed.settled);
        }

        return { position: completed.position, record: completed.record };
    }

    /** Write a run's pages, registration and position, answering its relayed origin. */
    async #writeRun(
        transaction: DatabaseConnection,
        page: Page,
        run: Stage,
        record: ReplicaRecord | undefined,
        options: WriteOptions,
    ): Promise<LogPosition | undefined> {
        // let go of every group on a snapshot past the first, and of rows of retired tables
        const isFirst = record === undefined || record.log === null;
        if (run.isSnapshot && !isFirst) {
            await transaction.delete(replicaGap).where(this.#match(replicaGap));
            await transaction.delete(replicaResult).where(this.#match(replicaResult));
        }
        const retired = this.#retired(transaction, record);
        const writing = { ...options, isReduced: Replica.#isReduced(record, options) };
        if (options.storageClock !== undefined) {
            await this.#storeAll(transaction, retired, options.storageClock);
        }
        await this.#excludeAll(transaction, retired, options.isHome);

        // write spilled, buffered and completing pages, past retired tables, and prune what a snapshot left out
        const delivered = run.isSnapshot ? this.#deliveries() : undefined;
        const left = new Set(retired.map((table) => table[TABLE].sqlName));
        let relayed =
            run.spilled > 0
                ? await this.#writeStage(transaction, run.spilled, delivered, left, writing)
                : undefined;
        const tail = [...run.pages, page];
        if (delivered !== undefined) {
            relayed =
                (await this.#writeBatch(transaction, tail, delivered, left, writing)) ?? relayed;
        } else {
            for (const item of tail) {
                relayed =
                    (await this.#write(transaction, item, delivered, left, writing)) ?? relayed;
            }
        }
        relayed = page.origin ?? relayed;
        if (delivered !== undefined) {
            await this.#pruneUndelivered(transaction, delivered, isFirst, writing);
        }

        // register what the run follows and publish the position its rows reflect
        await this.#register(transaction, page, record, options);
        await this.#publish(transaction, page, run, record, relayed);

        return relayed;
    }

    /** Report whether a source answered that it is down, without saying when it returns. */
    static #isDown(failure: Failure): boolean {
        const isAnswered = failure.reason !== "CONNECTION_UNAVAILABLE";
        const isUnavailable = Failure.condition(failure) === "UNAVAILABLE";

        return isAnswered && isUnavailable && failure.retryAfter === undefined;
    }

    /** Report whether a query of the replica closed. */
    static #isReduced(
        record: ReplicaRecord | undefined,
        { subscription }: Pick<ApplyOptions, "subscription">,
    ): boolean {
        const reflected = record?.subscription;

        return (
            subscription !== undefined &&
            reflected !== undefined &&
            Replica.#lacks(reflected.parameters, subscription.parameters)
        );
    }

    /** Report whether a later JSON value lacks a member of an earlier value. */
    static #lacks(before: JsonValue, after: JsonValue | undefined): boolean {
        // compare objects by member, and lists by element
        if (JsonValue.isObject(before)) {
            return (
                after === undefined ||
                !JsonValue.isObject(after) ||
                Object.entries(before).some(
                    ([name, value]) => value !== undefined && Replica.#lacks(value, after[name]),
                )
            );
        } else if (Array.isArray(before)) {
            return (
                !Array.isArray(after) ||
                before.some((value) => !after.some((other) => JsonValue.equals(value, other)))
            );
        }

        // compare any other value whole
        return after === undefined || !JsonValue.equals(before, after);
    }

    /** Record what a run follows, unless the record has it. */
    async #register(
        transaction: DatabaseConnection,
        page: Page,
        record: ReplicaRecord | undefined,
        options: ApplyOptions,
    ): Promise<void> {
        // read what the replica replicates
        const { subscription, audience } = options;
        const key = { name: this.name, scope: this.scope };
        const registration = {
            ...(page.scopes === undefined ? {} : { scopes: page.scopes }),
            ...(page.subjects === undefined ? {} : { subjects: page.subjects }),
            ...(page.replicas === undefined ? {} : { replicas: page.replicas }),
            ...(page.access === undefined ? {} : { access: page.access }),
            layouts: await this.#layouts(transaction),
            tables: [...this.#replicated.keys()],
        };

        // register what the run follows unless the record has it
        if (this.#isRegistered(record, registration.layouts, page, options)) {
            return;
        }
        await transaction
            .insert(replica)
            .values({ ...key, ...registration })
            .onConflictDoUpdate({ target: [replica.name, replica.scope], set: registration });
        await this.#writeLiving(transaction, record);
        // skip writing the subscription when its stored row already matches
        if (subscription !== undefined) {
            const columns = ReplicaSet.subscriptionColumns(
                key,
                subscription,
                audience,
                options.direction,
            );
            const [existing] = await transaction
                .select()
                .from(replicaSubscription)
                .where(this.#match(replicaSubscription));
            const isSame =
                existing !== undefined &&
                JsonValue.equals(columns, Table.completeRow(replicaSubscription, existing));
            if (!isSame) {
                await transaction
                    .insert(replicaSubscription)
                    .values(columns)
                    .onConflictDoUpdate({
                        target: [replicaSubscription.name, replicaSubscription.scope],
                        set: columns,
                    });
            }
        }
    }

    /** Publish the position a run's rows reflect, and drop its spilled pages. */
    async #publish(
        transaction: DatabaseConnection,
        page: Page,
        run: Stage,
        record: ReplicaRecord | undefined,
        relayed: LogPosition | undefined,
    ): Promise<void> {
        await this.#writePosition(transaction, Replica.#position(page, run, record, relayed));
        if (run.spilled > 0) {
            await transaction.delete(replicaPage).where(this.#match(replicaPage));
        }
    }

    /** Read the position a run reached at its source, with its home position. */
    static #position(
        page: Page,
        run: Stage,
        record: ReplicaRecord | undefined,
        relayed: LogPosition | undefined,
    ): ReplicaPosition {
        return { ...page.position, ...Replica.#originColumns(page, run, record, relayed) };
    }

    /** Move past a bare page's position in memory, taking a relaying source's origin. */
    static #beat(page: Page, reached: ReplicaPosition): ReplicaPosition {
        const { origin } = page;

        return {
            ...reached,
            ...page.position,
            ...(origin === undefined
                ? {}
                : {
                      originLog: origin.log,
                      originEpoch: origin.epoch,
                      originSequence: origin.sequence,
                  }),
        };
    }

    /** Read the home position of a replica position, absent before its first snapshot. */
    #home(at: ReplicaPosition): LogPosition | undefined {
        return ReplicaRecord.origin({ name: this.name, scope: this.scope, ...at });
    }

    /** Write the position the replica reached at its source, and its rows' home position. */
    async #writePosition(database: DatabaseConnection, position: ReplicaPosition): Promise<void> {
        await database
            .insert(replicaPosition)
            .values({ name: this.name, scope: this.scope, ...position })
            .onConflictDoUpdate({
                target: [replicaPosition.name, replicaPosition.scope],
                set: position,
            });
    }

    /** Report whether a page only moves the position of a stream's applied run. */
    static #isBeat(
        page: Page,
        staged: number,
        reached: ReplicaPosition,
        record: ReplicaRecord,
    ): boolean {
        return (
            !page.reset &&
            staged === 0 &&
            page.changes.length === 0 &&
            (page.results ?? []).length === 0 &&
            Replica.#isMarked(record, page) &&
            page.parameters === undefined &&
            page.position.log === reached.log &&
            page.position.epoch === reached.epoch
        );
    }

    /** Report whether a replica's prediction has layers a page may settle. */
    static async #isPredicting(
        database: DatabaseConnection,
        prediction: Prediction | undefined,
    ): Promise<boolean> {
        return prediction !== undefined && (await prediction.layers(database)).length > 0;
    }

    /** Log a reshape's changed parameters, and the elements each changed list gained and lost. */
    #logReshaped(
        database: DatabaseConnection,
        reflected: JsonObject,
        subscribed: JsonObject,
    ): void {
        // name the parameters whose canonical values differ
        const names = new Set([...Object.keys(reflected), ...Object.keys(subscribed)]);
        const changed = [...names].filter(
            (name) => !JsonValue.equals(reflected[name] ?? null, subscribed[name] ?? null),
        );
        const reshaped = {
            "destack.replica.name": this.name,
            "destack.replica.scope": this.scope,
            "db.namespace": database.state.name,
        };
        this.#scope(database).log.info("destack.replica.reshaped", {
            ...reshaped,
            "destack.replica.parameters": changed.toSorted(),
        });

        // log the elements each changed list gained and lost
        for (const name of changed) {
            const before = Replica.#elements(reflected[name]);
            const now = Replica.#elements(subscribed[name]);
            this.#scope(database).log.debug("destack.replica.reshaped.parameter", {
                ...reshaped,
                "destack.replica.parameter": name,
                "destack.replica.added": [...now].filter((each) => !before.has(each)),
                "destack.replica.removed": [...before].filter((each) => !now.has(each)),
            });
        }
    }

    /** Read a parameter's list elements in canonical form, or the value itself unless a list. */
    static #elements(value: JsonValue | undefined): Set<string> {
        const elements = Array.isArray(value) ? value : [value ?? null];

        return new Set(elements.map((element) => canonicalize(element)));
    }

    /** Report whether a record has the marks that a page sends. */
    static #isMarked(record: ReplicaRecord, page: Page): boolean {
        return (
            (page.scopes === undefined || JsonValue.equals(record.scopes, page.scopes)) &&
            (page.subjects === undefined || JsonValue.equals(record.subjects, page.subjects)) &&
            (page.replicas === undefined || JsonValue.equals(record.replicas, page.replicas)) &&
            (page.access === undefined || record.access === page.access)
        );
    }

    /**
     * Resolve the declared tables the replica recorded but no longer replicates.
     *
     * A device declares types as its views need them, so a recorded table may be undeclared.
     * Its rows stay until the replica replicates it again and resnapshots it as grown.
     */
    #retired(database: DatabaseConnection, record: ReplicaRecord | undefined): Table[] {
        const names = new Set((record?.tables ?? []).filter((name) => !this.#replicated.has(name)));

        return database.tables.filter((table) => names.has(table[TABLE].sqlName));
    }

    /** Take every row the replica includes out of some tables, children first. */
    async #excludeAll(
        database: DatabaseConnection,
        tables: readonly Table[],
        isHome: ApplyOptions["isHome"],
    ): Promise<void> {
        for (const table of tables.toReversed()) {
            let keys = await this.#keys(database, table);
            while (keys.length > 0) {
                await this.#exclude(database, table, keys, isHome);
                keys = await this.#keys(database, table);
            }
        }
    }

    /** Store every row of some tables. */
    async #storeAll(
        database: DatabaseConnection,
        tables: readonly Table[],
        clock: Pick<Clock, "now">,
    ): Promise<void> {
        for (const table of tables) {
            // store the rows in batches
            let keys = await this.#keys(database, table);
            while (keys.length > 0) {
                await this.#store(database, table, keys, clock);
                keys = await this.#keys(database, table, nth(keys, keys.length - 1));
            }
        }
    }

    /** Store the rows of a table that no other replica has. */
    async #store(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
        clock: Pick<Clock, "now">,
    ): Promise<void> {
        // read the rows no other replica has
        const others = await this.#others(database, table, keys);
        const alone = keys.filter((key) => !others.has(key));
        const name = ReplicaSet.storedName(clock.now());
        for (let start = 0; start < alone.length; start += PRUNE_BATCH) {
            const rows = await database
                .select()
                .from(replicaKey)
                .where(
                    and(
                        this.#match(replicaKey),
                        eq(replicaKey.table, table[TABLE].sqlName),
                        inArray(replicaKey.key, alone.slice(start, start + PRUNE_BATCH)),
                    ),
                );

            // record the rows as stored
            await database.upsert(
                replicaKey,
                rows.map((row) => ({ ...row, name })),
            );
        }
    }

    /** Mark some rows as followed again. */
    async #unstore(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
    ): Promise<void> {
        for (let start = 0; start < keys.length; start += PRUNE_BATCH) {
            await database
                .delete(replicaKey)
                .where(
                    and(
                        ReplicaSet.isStored(),
                        eq(replicaKey.table, table[TABLE].sqlName),
                        inArray(replicaKey.key, keys.slice(start, start + PRUNE_BATCH)),
                    ),
                );
        }
    }

    /** Start collecting the keys a snapshot delivers, by replicated table. */
    #deliveries(): Map<string, Set<string>> {
        return new Map(this.tables.map((table) => [table[TABLE].sqlName, new Set<string>()]));
    }

    /** Write the stage's pages in batches, returning a relaying source's last home position. */
    async #writeStage(
        transaction: DatabaseConnection,
        staged: number,
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        left: ReadonlySet<string>,
        options: WriteOptions,
    ): Promise<LogPosition | undefined> {
        let relayed: LogPosition | undefined;
        for (let start = 0; start < staged; start += STAGED_BATCH) {
            // read one batch of staged pages in order
            const batch = await transaction
                .select({ page: replicaPage.page })
                .from(replicaPage)
                .where(
                    and(
                        this.#match(replicaPage),
                        gte(replicaPage.index, start),
                        lt(replicaPage.index, start + STAGED_BATCH),
                    ),
                )
                .orderBy(asc(replicaPage.index));

            // merge snapshot pages per table to cut upsert round trips, else write each page in order
            if (delivered !== undefined) {
                relayed =
                    (await this.#writeBatch(
                        transaction,
                        batch.map((row) => row.page),
                        delivered,
                        left,
                        options,
                    )) ?? relayed;
            } else {
                for (const row of batch) {
                    relayed =
                        (await this.#write(transaction, row.page, delivered, left, options)) ??
                        relayed;
                }
            }
        }

        return relayed;
    }

    /** Remove the rows a snapshot left out, children first. */
    async #pruneUndelivered(
        transaction: DatabaseConnection,
        delivered: ReadonlyMap<string, Set<string>>,
        isFirst: boolean,
        { isHome, storageClock, isReduced }: WriteOptions,
    ): Promise<void> {
        // read the rows the replica includes that the snapshot left out, absent on a first snapshot
        const stale = isFirst
            ? new Map<string, string[]>()
            : await this.#undelivered(transaction, delivered);
        for (const table of this.tables.toReversed()) {
            // take them out, then the rows of the replica's scope and condition it did not write
            const name = table[TABLE].sqlName;
            const left = stale.get(name) ?? [];
            if (storageClock !== undefined && isReduced === true) {
                await this.#store(transaction, table, left, storageClock);
            }
            await this.#exclude(transaction, table, left, isHome);
            if (!this.#isKeyed(table)) {
                await this.#pruneSelected(transaction, table, found(delivered, name), isHome);
            }
        }
    }

    /** Write a page's changes in commit order, returning a relaying source's home position. */
    async #write(
        transaction: DatabaseConnection,
        page: Page,
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        left: ReadonlySet<string>,
        options: WriteOptions,
    ): Promise<LogPosition | undefined> {
        return this.#writeBatch(transaction, [page], delivered, left, options);
    }

    /** Write pages merged per table, returning a relaying source's last home position. */
    async #writeBatch(
        transaction: DatabaseConnection,
        pages: readonly Page[],
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        left: ReadonlySet<string>,
        options: WriteOptions,
    ): Promise<LogPosition | undefined> {
        // batch each table's writes across the pages
        const { isHome, isChanged, storageClock, isReduced } = options;
        const batches = new Map<Table, Batch>();
        let origin: LogPosition | undefined;
        const results: NonNullable<Page["results"]>[number][] = [];
        for (const page of pages) {
            const collected = await this.#collect(page, delivered, left, options, batches);
            origin = collected.origin ?? origin;
            if (page.results !== undefined) {
                results.push(...page.results);
            }
        }

        // delete the removed rows children first and write the retained rows parents first
        const ordered = this.tables.flatMap((table): [Table, Batch][] => {
            const batch = batches.get(table);

            return batch === undefined ? [] : [[table, batch]];
        });
        const hasGaps = ordered.length > 0 && (await this.#gaps(transaction)) > 0;
        for (const [table, batch] of ordered.toReversed()) {
            if (hasGaps) {
                await this.#closeGaps(transaction, table, batch);
            }
            if (batch.gaps.size > 0) {
                await this.#writeGaps(transaction, table, batch, delivered, isChanged);
            }
            if (batch.removed.size > 0) {
                const removed = [...batch.removed.keys()];
                if (storageClock !== undefined && isReduced === true) {
                    await this.#store(transaction, table, removed, storageClock);
                }
                await this.#exclude(transaction, table, removed, isHome);
            }
        }
        for (const [table, batch] of ordered) {
            if (batch.shown.size > 0) {
                await this.#writeRows(transaction, table, batch, isHome);
            }
            if (batch.shown.size > 0 && storageClock !== undefined) {
                await this.#unstore(transaction, table, [...batch.shown.keys()]);
            }
        }

        // retain the groups
        await this.#storeResults(transaction, results);

        return origin;
    }

    /** Count the rows the replica leaves out. */
    async #gaps(database: DatabaseConnection): Promise<number> {
        const [left] = await database
            .select({ rows: count() })
            .from(replicaGap)
            .where(this.#match(replicaGap));

        return left?.rows ?? 0;
    }

    /** Forget the gaps of rows that a batch shows or lets go. */
    async #closeGaps(transaction: DatabaseConnection, table: Table, batch: Batch): Promise<void> {
        const keys = [...batch.shown.keys(), ...batch.removed.keys()];
        for (let start = 0; start < keys.length; start += PRUNE_BATCH) {
            await transaction
                .delete(replicaGap)
                .where(
                    and(
                        this.#match(replicaGap),
                        eq(replicaGap.table, table[TABLE].sqlName),
                        inArray(replicaGap.key, keys.slice(start, start + PRUNE_BATCH)),
                    ),
                );
        }
    }

    /** Record the rows that this release cannot read, and take their earlier copies out. */
    async #writeGaps(
        transaction: DatabaseConnection,
        table: Table,
        batch: Batch,
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        isChanged: ChangeCheck | undefined,
    ): Promise<void> {
        const name = table[TABLE].sqlName;
        for (const [key, { row, error }] of batch.gaps) {
            // keep the earlier copy of a row with changes to send
            if (isChanged?.(table, row) === true) {
                delivered?.get(name)?.add(key);
            } else {
                batch.removed.set(key, Key.parse(table, key));
            }

            // record and log it
            await this.#recordGap(transaction, table, key, schema.prettifyError(error));
        }
    }

    /** Record a row that the replica leaves out, and log the reason. */
    async #recordGap(
        transaction: DatabaseConnection,
        table: Table,
        key: string,
        reason: string,
    ): Promise<void> {
        const name = table[TABLE].sqlName;
        await transaction
            .insert(replicaGap)
            .values({ name: this.name, scope: this.scope, table: name, key })
            .onConflictDoNothing();
        this.#scope(transaction).log.warn("destack.replica.gap", {
            "destack.replica.table": name,
            "destack.replica.key": key,
            "error.message": reason,
        });
    }

    /** Collect a page's changes into table batches, past those of the tables the run left. */
    async #collect(
        page: Page,
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        left: ReadonlySet<string>,
        options: ApplyOptions,
        batches: Map<Table, Batch> = new Map<Table, Batch>(),
    ): Promise<{
        readonly batches: Map<Table, Batch>;
        readonly origin: LogPosition | undefined;
    }> {
        // collect each change in commit order
        let origin: LogPosition | undefined;
        for (const change of page.changes) {
            const table = this.#replicated.get(change.table);

            // take a relaying source's replica position as the home position
            if (change.table === replicaPosition[TABLE].sqlName) {
                origin = this.#relayed(change);
            }
            // pass over a change of a table the run left, whose rows it took out
            else if (left.has(change.table)) {
                continue;
            }
            // refuse a table outside the replica
            else if (table === undefined) {
                throw SyncError.of(
                    "SOURCE_UNREACHABLE",
                    `could not apply page table '${change.table}' outside replica '${this.name}'`,
                );
            }
            // stage a replicated row's change with its machine-bound values opened
            else {
                await Replica.#collectBatched(batches, table, change, delivered, options);
            }
        }

        return { batches, origin };
    }

    /** Read the home position a relaying source's replica record sends. */
    #relayed(change: RowChange): LogPosition {
        const origin =
            change.operation === "delete"
                ? undefined
                : ReplicaRecord.origin(
                      Table.selectSchema(replicaPosition).parse(
                          Table.decode(replicaPosition, change.row),
                      ),
                  );
        if (origin === undefined) {
            throw DatabaseError.of(
                "EPOCH_CONFLICT",
                `cannot follow '${this.scope}': replication stopped`,
            );
        }

        return origin;
    }

    /** Write a table's retained rows of one page and record them as included. */
    async #writeRows(
        transaction: DatabaseConnection,
        table: Table,
        batch: Batch,
        isHome: ApplyOptions["isHome"],
    ): Promise<void> {
        // extract retained rows, keys and hidden columns once from the netted map
        const keys: string[] = [];
        const shown: Row[] = [];
        const hidden: (readonly string[])[] = [];
        for (const [key, entry] of batch.shown) {
            keys.push(key);
            shown.push(entry.row);
            hidden.push(entry.hidden);
        }

        // write the retained rows with hidden columns cleared and record them as included
        const { ciphertext } = table[TABLE];
        const rows = await this.#conceal(transaction, ciphertext, shown, hidden);
        const isKeyed = ciphertext[TABLE].uniqueKeys.length > 1;
        // write a table of no further unique key directly, as its rows conflict only by their own key
        if (!isKeyed) {
            await transaction.upsert(ciphertext, rows);
        }
        // write the others in a savepoint, and once a stale row holds a unique key, drop it and write again: the source keeps keys unique
        else {
            try {
                await transaction.transaction((savepoint) => savepoint.upsert(ciphertext, rows));
            } catch (error) {
                if (!DatabaseError.is(error, "ROW_EXISTS")) {
                    throw error;
                }

                // write the rows again, without those whose unique key a row that lives here has
                const refused = await Replica.#dropStale(transaction, ciphertext, shown, (row) =>
                    isHome(table, row),
                );
                if (refused.size > 0) {
                    await this.#refuse(transaction, table, batch, refused, isHome);

                    return;
                }
                await transaction.upsert(ciphertext, rows);
            }
        }
        await this.#include(transaction, ciphertext, keys, hidden);
    }

    /** Leave out the rows whose unique key a row that lives here has, and write the others. */
    async #refuse(
        transaction: DatabaseConnection,
        table: Table,
        batch: Batch,
        refused: ReadonlySet<string>,
        isHome: ApplyOptions["isHome"],
    ): Promise<void> {
        // delete their earlier copies, and record each as a gap
        await this.#exclude(transaction, table, [...refused], isHome);
        for (const key of refused) {
            await this.#recordGap(transaction, table, key, "unique key of a row that lives here");
        }

        // write the other rows
        const shown = new Map([...batch.shown].filter(([key]) => !refused.has(key)));
        if (shown.size > 0) {
            await this.#writeRows(transaction, table, { ...batch, shown }, isHome);
        }
    }

    /**
     * Delete rows with a written row's unique key: stale ones with all replicas' records.
     *
     * Return the keys of the written rows whose unique key a row that lives here has.
     */
    static async #dropStale(
        transaction: DatabaseConnection,
        table: Table,
        rows: readonly Row[],
        isHome: (row: Row) => boolean,
    ): Promise<ReadonlySet<string>> {
        // index the written rows by their own key
        const declared = table[TABLE];
        const written = new Map(rows.map((row) => [Key.name(table, row), row]));
        const stale = new Map<string, Key>();
        const moving = new Map<string, Key>();
        const refused = new Set<string>();
        for (const unique of declared.uniqueKeys) {
            // compile the condition of the rows that the key covers
            const where = unique.where ?? {};
            const covered = Predicate.compile(
                Condition.resolve(where, Namespace.fields(table)),
                table,
            );
            const covers = (row: Row) => Predicate.matches(covered, row);

            // match each row's values in one query, leaving rows with a null unless nulls share keys
            const conditions = rows.filter(covers).flatMap((row) => {
                // pair each column with its value, a null as a null match
                const pairs = unique.columns.map((column) => {
                    const value = row[column];

                    return [
                        column,
                        value === null || value === undefined ? { isNull: true } : value,
                    ] as const;
                });
                const entries = pairs.filter((pair): pair is readonly [string, Entry] =>
                    isEntry(pair[1]),
                );
                const isNullish = entries.some(([, value]) => typeof value === "object");

                // match rows whose values all compare, leaving a null unless nulls share keys
                const isMatched =
                    entries.length === pairs.length && (!isNullish || unique.isNullsNotDistinct);

                // compare each column, a composite's column through its composite
                const compared = entries.map(([column, value]) => declared.compare(column, value));

                return isMatched ? [{ AND: compared }] : [];
            });
            if (conditions.length === 0) {
                continue;
            }

            // take the rows holding them: stale ones the page leaves, moving ones it writes with other values
            const held = await transaction
                .snapshot()
                .read(table)
                .findMany({ where: { AND: [where, { OR: conditions }] } });
            for (const row of held) {
                const name = Key.name(table, row);
                const page = written.get(name);
                // leave a row the page writes with the same values, which holds its own key
                if (
                    page !== undefined &&
                    covers(page) &&
                    unique.columns.every((column) => page[column] === row[column])
                ) {
                    continue;
                }
                // refuse the written rows with the key of a row that lives here
                else if (isHome(row)) {
                    for (const each of rows.filter(covers)) {
                        if (unique.columns.every((column) => each[column] === row[column])) {
                            refused.add(Key.name(table, each));
                        }
                    }
                }
                // drop a row the page writes again with other values, keeping every replica's record
                else if (page !== undefined) {
                    moving.set(name, Key.parse(table, name));
                }
                // drop a row the page leaves with every replica's record, as the source deleted it
                else {
                    stale.set(name, Key.parse(table, name));
                }
            }
        }

        // delete the moving rows, which the page writes again
        if (moving.size > 0) {
            await transaction.remove(table, [...moving.values()]);
        }

        // delete the stale rows and every replica's record of them
        if (stale.size > 0) {
            await transaction
                .delete(replicaKey)
                .where(
                    and(
                        eq(replicaKey.table, declared.sqlName),
                        inArray(replicaKey.key, [...stale.keys()]),
                    ),
                );
            await transaction.remove(table, [...stale.values()]);
        }

        return refused;
    }

    /** Retain or let go of groups, or every group of a query, a batch of groups per statement. */
    async #storeResults(
        transaction: DatabaseConnection,
        results: readonly ResultChange[],
    ): Promise<void> {
        // collect each group's last change and let go of a whole query at once
        const groups = new Map<string, GroupWrite>();
        for (const result of results) {
            const key = {
                name: this.name,
                scope: this.scope,
                query: result.query,
                group: canonicalize(result.group),
            };
            // let go of every group of a query
            if (result.values === null && result.group === null) {
                await Replica.#writeGroups(transaction, groups);
                await transaction
                    .delete(replicaResult)
                    .where(and(this.#match(replicaResult), eq(replicaResult.query, result.query)));
            }
            // let go of an empty group
            else if (result.values === null) {
                groups.set(JSON.stringify(key), { key, row: null });
            }
            // refuse a retained group without a row count
            else if (result.rows === undefined) {
                throw SyncError.of(
                    "SOURCE_UNREACHABLE",
                    `could not read the rows of a group of '${result.query}' in the page`,
                );
            }
            // write the group's values
            else {
                const row = {
                    ...key,
                    values: { ...result.values },
                    rows: result.rows,
                    averages: result.averages === undefined ? null : { ...result.averages },
                };
                groups.set(JSON.stringify(key), { key, row });
            }
        }
        await Replica.#writeGroups(transaction, groups);
    }

    /** Decide whether only the replica's keys select a table's rows here. */
    #isKeyed(table: Table): boolean {
        const isRelated =
            Predicate.relations(Condition.any(this.where.get(table) ?? [], table)).length > 0;

        return (
            this.within.has(table) ||
            this.everywhere.has(table) ||
            this.includes.has(table) ||
            isRelated
        );
    }

    /** Read the keys the replica includes that a snapshot left out, by table, a batch at a time. */
    async #undelivered(
        database: DatabaseConnection,
        delivered: ReadonlyMap<string, Set<string>>,
    ): Promise<Map<string, string[]>> {
        // start with no stale keys, before the first batch
        const stale = new Map<string, string[]>();
        let last: { readonly table: string; readonly key: string } | undefined;
        do {
            // read the next batch of included keys of the snapshot's tables, in table and key order
            const rows = await database
                .select({ table: replicaKey.table, key: replicaKey.key })
                .from(replicaKey)
                .where(
                    and(
                        this.#match(replicaKey),
                        inArray(replicaKey.table, [...delivered.keys()]),
                        last === undefined
                            ? undefined
                            : or(
                                  gt(replicaKey.table, last.table),
                                  and(
                                      eq(replicaKey.table, last.table),
                                      gt(replicaKey.key, last.key),
                                  ),
                              ),
                    ),
                )
                .orderBy(asc(replicaKey.table), asc(replicaKey.key))
                .limit(PRUNE_BATCH);
            last = rows.at(-1);

            // keep each key the snapshot left out
            for (const row of rows.filter((each) => !found(delivered, each.table).has(each.key))) {
                const keys = stale.get(row.table) ?? [];
                keys.push(row.key);
                stale.set(row.table, keys);
            }
        } while (last !== undefined);

        return stale;
    }

    /** Take the rows a snapshot left out of a table within the replica's scope and condition. */
    async #pruneSelected(
        database: DatabaseConnection,
        table: Table,
        delivered: ReadonlySet<string>,
        isHome: ApplyOptions["isHome"],
    ): Promise<void> {
        // select the keys of the replica's rows in key order
        const order = Order.complete([], table);
        const fields = Object.fromEntries(
            table[TABLE].key.map((name) => [name, table[TABLE].column(name)]),
        );
        const scoped = Node.scoped(this.scopes.get(table) ?? [this.scope]);
        const matching = Condition.any(this.where.get(table) ?? [{}], table);
        const where = and(
            Condition.render(scoped, table),
            Predicate.render(matching, Predicate.bind(table, {})),
        );
        let last: Row | undefined;
        do {
            // read the next batch of keys
            const rows = await database
                .select(fields)
                .from(table)
                .where(and(where, last === undefined ? undefined : Order.after(order, table, last)))
                .orderBy(...Order.render(order, table))
                .limit(PRUNE_BATCH);
            last = rows.at(-1);

            // take out the rows the snapshot left out
            const stale = rows
                .map((row) => Key.name(table, row))
                .filter((name) => !delivered.has(name));
            await this.#exclude(database, table, stale, isHome);
        } while (last !== undefined);
    }

    /** Clear the columns the replica hides on some rows, except a column another replica shows. */
    async #conceal(
        database: DatabaseConnection,
        table: Table,
        rows: readonly Row[],
        hidden: readonly (readonly string[])[],
    ): Promise<Row[]> {
        // read what the other replicas hide on the rows hiding columns
        const hiding = zip(rows, hidden)
            .filter(([, columns]) => columns.length > 0)
            .map(([row]) => row);
        const others = await this.#others(
            database,
            table,
            hiding.map((row) => Key.name(table, row)),
        );

        // read the stored values of the rows another replica includes
        const shared = hiding.filter((row) => others.has(Key.name(table, row)));
        const stored = new Map(
            (await Replica.#storedRows(database, table, shared)).map((row) => [
                Key.name(table, row),
                row,
            ]),
        );

        return zip(rows, hidden).map(([row, columns]) => {
            // leave a hidden column as stored while another replica shows it
            const name = Key.name(table, row);
            const elsewhere = others.get(name) ?? [];
            const values = columns.map((column): [string, ColumnValue] => [
                column,
                elsewhere.some((other) => !other.includes(column))
                    ? (stored.get(name)?.[column] ?? null)
                    : null,
            ]);

            return { ...row, ...Object.fromEntries(values) };
        });
    }

    /** Read the columns the other replicas hide on some rows, by row key. */
    async #others(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
    ): Promise<Map<string, string[][]>> {
        // read the other replicas' records of the rows, a batch at a time
        const name = table[TABLE].sqlName;
        const others = new Map<string, string[][]>();
        for (let start = 0; start < keys.length; start += PRUNE_BATCH) {
            const records = await database
                .select({ key: replicaKey.key, concealed: replicaKey.concealed })
                .from(replicaKey)
                .where(
                    and(
                        not(this.#match(replicaKey)),
                        eq(replicaKey.table, name),
                        inArray(replicaKey.key, keys.slice(start, start + PRUNE_BATCH)),
                    ),
                );
            for (const row of records) {
                let concealed = others.get(row.key);
                if (concealed === undefined) {
                    concealed = [];
                    others.set(row.key, concealed);
                }
                concealed.push(row.concealed);
            }
        }

        return others;
    }

    /** Record the rows the replica includes and the columns it hides on each. */
    async #include(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
        hidden: readonly (readonly string[])[],
    ): Promise<void> {
        const name = table[TABLE].sqlName;
        await database.upsert(
            replicaKey,
            zip(keys, hidden).map(([key, concealed]) => ({
                name: this.name,
                scope: this.scope,
                table: name,
                key,
                concealed: [...concealed],
            })),
        );
    }

    /** Take some rows out of the replica, deleting the copies no replica includes any longer. */
    async #exclude(
        database: DatabaseConnection,
        table: Table,
        keys: readonly string[],
        isHome: ApplyOptions["isHome"],
    ): Promise<void> {
        // leave the predefined rows to the database, which stores them identical everywhere
        const declared = keys.filter((key) => !Key.isPredefined(table, Key.parse(table, key)));

        // take the rows out of the replica
        const name = table[TABLE].sqlName;
        for (let start = 0; start < declared.length; start += PRUNE_BATCH) {
            const batch = declared.slice(start, start + PRUNE_BATCH);
            const selected = and(
                this.#match(replicaKey),
                eq(replicaKey.table, name),
                inArray(replicaKey.key, batch),
            );
            const shown = await database
                .select({ key: replicaKey.key, concealed: replicaKey.concealed })
                .from(replicaKey)
                .where(selected);
            await database.delete(replicaKey).where(selected);

            // leave the rows that live here as they are
            const stored = await Replica.#storedRows(
                database,
                table[TABLE].ciphertext,
                batch.map((key) => Key.parse(table, key)),
            );
            const homes = new Set(
                stored.filter((row) => isHome(table, row)).map((row) => Key.name(table, row)),
            );
            const copies = batch.filter((key) => !homes.has(key));

            // delete the copies no other replica includes
            const others = await this.#others(database, table, copies);
            const deleted = copies
                .filter((key) => !others.has(key))
                .map((key) => Key.parse(table, key));
            await database.remove(table, deleted);

            // clear the columns only this replica showed on the copies the others retain
            await Replica.#clearShown(
                database,
                table,
                shown.filter(({ key }) => !homes.has(key)),
                others,
            );
        }
    }

    /** Match the replica's rows of a bookkeeping table keyed by name and scope. */
    #match(
        table:
            | typeof replica
            | typeof replicaScope
            | typeof replicaSubscription
            | typeof replicaPosition
            | typeof replicaPage
            | typeof replicaResult
            | typeof replicaKey
            | typeof replicaGap,
    ): SQL {
        return and(eq(table.name, this.name), eq(table.scope, this.scope));
    }

    /** Read the next batch of row keys of a table, sorted. */
    async #keys(database: DatabaseConnection, table: Table, after = ""): Promise<string[]> {
        const rows = await database
            .select({ key: replicaKey.key })
            .from(replicaKey)
            .where(
                and(
                    this.#match(replicaKey),
                    eq(replicaKey.table, table[TABLE].sqlName),
                    gt(replicaKey.key, after),
                ),
            )
            .orderBy(asc(replicaKey.key))
            .limit(PRUNE_BATCH);

        return rows.map((row) => row.key);
    }

    /** Collect a replicated row's change into its table's batch, a gap for one it cannot read. */
    static async #collectBatched(
        batches: Map<Table, Batch>,
        table: Table,
        change: RowChange,
        delivered: ReadonlyMap<string, Set<string>> | undefined,
        { open, isHome }: ApplyOptions,
    ): Promise<void> {
        // leave a predefined row to the database, which stores it identical everywhere
        const { decoded, error } = Replica.#decode(table[TABLE].ciphertext, change);
        if (Key.isPredefined(table, decoded)) {
            return;
        }

        // leave out the copy of a row that lives in this database
        if (change.operation !== "delete" && isHome(table, decoded)) {
            return;
        }

        // open the row and net its key in commit order for a snapshot's retractions
        const row =
            open === undefined || change.operation === "delete" || error !== undefined
                ? decoded
                : await open(table, decoded);
        const key = Key.name(table, row);
        let batch = batches.get(table);
        if (batch === undefined) {
            batch = { shown: new Map(), removed: new Map(), gaps: new Map() };
            batches.set(table, batch);
        }
        if (error !== undefined) {
            batch.shown.delete(key);
            batch.removed.delete(key);
            batch.gaps.set(key, { row: change.row, error });
            delivered?.get(change.table)?.delete(key);
        } else if (change.operation === "delete") {
            batch.gaps.delete(key);
            batch.shown.delete(key);
            batch.removed.set(key, row);
            delivered?.get(change.table)?.delete(key);
        } else {
            batch.gaps.delete(key);
            batch.removed.delete(key);
            batch.shown.set(key, { row, hidden: change.concealed ?? [] });
            if (delivered !== undefined) {
                found(delivered, change.table).add(key);
            }
        }
    }

    /** Decode a changed row, its key alone where this release cannot read it. */
    static #decode(
        table: Table,
        change: RowChange,
    ): { readonly decoded: Row; readonly error?: schema.Error } {
        try {
            return { decoded: Table.receive(table, change.row) };
        } catch (error) {
            if (!(error instanceof schema.Error)) {
                throw error;
            }
            const decoded = Key.decode(table, change.row);

            return change.operation === "delete" ? { decoded } : { decoded, error };
        }
    }

    /** Write the collected group changes and clear them. */
    static async #writeGroups(
        transaction: DatabaseConnection,
        groups: Map<string, GroupWrite>,
    ): Promise<void> {
        // take the collected changes
        const entries = [...groups.values()];
        groups.clear();

        // remove the let go groups and write the retained ones
        await transaction.remove(
            replicaResult,
            entries.flatMap(({ key, row }) => (row === null ? [key] : [])),
        );
        await transaction.upsert(
            replicaResult,
            entries.flatMap(({ row }) => (row === null ? [] : [row])),
        );
    }

    /** Add a predicted row image to its group, or take it away. */
    static #predictGroups(
        node: Node,
        groups: Map<string, GroupPrediction>,
        row: Row,
        sign: 1 | -1,
    ): void {
        // find or start the row's group
        const group = node.rowGroup(row);
        const key = canonicalize(group);
        const known = groups.get(key) ?? {
            group,
            values: node.emptyValues(),
            rows: 0,
            averages: {},
        };
        groups.set(key, known);
        known.rows += sign;

        // add to counts, sums and averages, and pass extremes on additions
        const aggregate = node.aggregate;
        if (aggregate === undefined) {
            throw new TypeError(`node '${node.name}' predicts groups without an aggregate`);
        }
        const before = { ...known.values };
        for (const [name, measure] of Object.entries(aggregate.values)) {
            const current = known.values[name] ?? null;
            // count every row
            if (measure.function === "count") {
                known.values[name] = Number(current ?? 0) + sign;
                continue;
            }

            // take an added row past the extreme order
            if (measure.function === "first" || measure.function === "last") {
                const direction = measure.function === "last" ? 1 : -1;
                const extreme = measure.function === "last" ? "max" : "min";
                const bound = before[Node.measureName(extreme, measure.by)] ?? null;
                const order = row[measure.by] ?? null;
                const compared =
                    bound === null || order === null
                        ? undefined
                        : Order.values(order, node.fromJson(measure.by, bound));
                const isPast = compared === undefined || Math.sign(compared) === direction;
                if (sign === 1 && order !== null && isPast) {
                    const value = row[measure.column] ?? null;
                    known.values[name] = value === null ? null : node.scalar(measure.column, value);
                }
                continue;
            }

            // read the measured column's present value
            const value = row[measure.column] ?? null;
            const present = value === null ? null : node.scalar(measure.column, value);
            if (present === null) {
                continue;
            }
            // sum present values
            if (measure.function === "sum") {
                known.values[name] = Replica.#addScalar(current, present, sign);
            }
            // average present values through their sum and count
            else if (measure.function === "avg") {
                const average = known.averages[name] ?? { sum: 0, count: 0 };
                const next = {
                    sum: Replica.#addScalar(average.sum, present, sign),
                    count: average.count + sign,
                };
                known.averages[name] = next;
                known.values[name] = next.count === 0 ? null : Number(next.sum) / next.count;
            }
            // pass an added value that beats the extreme
            else if (sign === 1) {
                const order =
                    current === null
                        ? undefined
                        : Order.values(
                              node.fromJson(measure.column, present),
                              node.fromJson(measure.column, current),
                          );
                if (order === undefined || (measure.function === "min" ? order < 0 : order > 0)) {
                    known.values[name] = present;
                }
            }
        }
    }

    /** Read why a page rebases the predictions, none if it does not. */
    static async #rebaseReason(
        transaction: DatabaseConnection,
        page: Page,
        run: Stage,
        prediction: Prediction,
        confirmed: Confirmation | undefined,
    ): Promise<RebaseReason | undefined> {
        // take a single page's confirmation
        if (confirmed !== undefined) {
            return confirmed.kind === "rebase" ? confirmed.reason : undefined;
        } else if (run.isSnapshot) {
            return "snapshot";
        } else if (run.pages.length > 0 || run.spilled > 0) {
            return "stage";
        } else if ((page.results ?? []).length > 0) {
            return "results";
        }

        // rebase onto a page changing a layer's tables or including its mutation
        const layers = await prediction.layers(transaction);
        const tables = new Set(page.changes.map((change) => change.table));
        const isOverlap =
            layers.length > 0 &&
            (layers.some((read) => read.some((table) => tables.has(table))) ||
                (await prediction.includes(transaction, page.origin ?? page.position)));

        return isOverlap ? "overlap" : undefined;
    }

    /** Read the stored rows of a table by the keys of some rows. */
    static #storedRows(
        database: DatabaseConnection,
        table: Table,
        keys: readonly Row[],
    ): Promise<Row[]> {
        const primary = table[TABLE].key;

        return database.snapshot().select(
            table,
            primary,
            keys.map((key) => primary.map((column) => key[column])),
        );
    }

    /** Clear the columns only a replica showed on rows that other replicas retain. */
    static async #clearShown(
        database: DatabaseConnection,
        table: Table,
        shown: readonly { readonly key: string; readonly concealed: readonly string[] }[],
        others: ReadonlyMap<string, readonly (readonly string[])[]>,
    ): Promise<void> {
        // take the columns every other replica hides and this replica showed
        const cleared = shown.flatMap(({ key, concealed }) => {
            const hidden = others.get(key) ?? [];
            const columns = (hidden[0] ?? []).filter(
                (column) =>
                    !concealed.includes(column) && hidden.every((each) => each.includes(column)),
            );

            return columns.length === 0 ? [] : [{ key: Key.parse(table, key), columns }];
        });

        // write the stored rows back with those columns cleared
        const clearing = new Map(
            cleared.map(({ key, columns }) => [Key.name(table, key), columns]),
        );
        const stored = await Replica.#storedRows(
            database,
            table,
            cleared.map(({ key }) => key),
        );
        await database.upsert(
            table,
            stored.map((row) => {
                const columns = found(clearing, Key.name(table, row));

                return { ...row, ...Object.fromEntries(columns.map((column) => [column, null])) };
            }),
        );
    }

    /** Add a JSON value to a sum, or take it away. */
    static #addScalar(sum: Scalar, value: Scalar, sign: 1 | -1): Scalar {
        return typeof sum === "string" || typeof value === "string"
            ? String(BigInt(sum ?? 0) + BigInt(sign) * BigInt(value ?? 0))
            : Number(sum ?? 0) + sign * Number(value);
    }

    /** Decide the home origin a run records. */
    static #originColumns(
        page: Page,
        run: Stage,
        record: ReplicaRecord | undefined,
        relayed: LogPosition | undefined,
    ): Pick<ReplicaPosition, "originLog" | "originEpoch" | "originSequence"> {
        // take a relaying source's position
        if (relayed !== undefined) {
            return {
                originLog: relayed.log,
                originEpoch: relayed.epoch,
                originSequence: relayed.sequence,
            };
        }
        // record no origin for rows at home
        else if (run.isSnapshot || record?.originLog === null) {
            return { originLog: null, originEpoch: null, originSequence: null };
        }
        // refuse a page past a snapshot without the record the snapshot wrote
        else if (record === undefined) {
            throw new TypeError("a replica page past its snapshot has no record");
        }
        // take the recorded relayed position
        else {
            return {
                originLog: record.originLog,
                originEpoch: record.originEpoch,
                originSequence: record.originSequence,
            };
        }
    }
}

/** A run of staged pages a completing page applies. */
interface Stage {
    /** The incomplete pages buffered in memory before the completing one. */
    readonly pages: readonly Page[];
    /** The pages spilled to the stage table before the completing one. */
    readonly spilled: number;
    /** Whether the run starts with a snapshot. */
    readonly isSnapshot: boolean;
}

/** A group as predictions change it. */
type GroupPrediction = Group & { rows: number };

/** The options of a write inside an apply. */
type WriteOptions = ApplyOptions & {
    /** Whether a row has changes that its home has not executed, none when absent. */
    readonly isChanged?: ChangeCheck;
    /** Whether a query of the replica closed. */
    readonly isReduced?: boolean;
};

/** A table's netted writes across a batch of pages. */
interface Batch {
    /** The retained rows and their hidden columns, by row key. */
    readonly shown: Map<string, { readonly row: Row; readonly hidden: readonly string[] }>;
    /** The let go rows, by row key. */
    readonly removed: Map<string, Row>;
    /** The rows in a shape this release lacks, by row key, with the reason. */
    readonly gaps: Map<string, { readonly row: RowChange["row"]; readonly error: schema.Error }>;
}

/** A group's last change in one page. */
interface GroupWrite {
    /** The group's key. */
    readonly key: Key<typeof replicaResult>;
    /** The group's retained row or null for a let go group. */
    readonly row: Insert<typeof replicaResult> | null;
}

/** How a replica registers in a database, with the subscription it follows. */
export type RegisterOptions<Followed extends SubscriptionRecord = SubscriptionRecord> =
    | {
          /** The subscription the replica follows. */
          readonly subscription: Followed;
          /** Whose access the source decides the rows by. */
          readonly audience: PublicationAudience;
          /** How the rows arrive: pulled by the follower, or pushed by the publisher. */
          readonly direction: ReplicaDirection;
      }
    | {
          /** No subscription, for a replica without one. */
          readonly subscription?: undefined;
          /** No audience, for a replica without a subscription. */
          readonly audience?: undefined;
          /** No direction, for a replica without a subscription. */
          readonly direction?: undefined;
      };

/** How a replica applies its source's pages. */
export type ApplyOptions<Followed extends SubscriptionRecord = SubscriptionRecord> =
    RegisterOptions<Followed> & {
        /** Whether a row lives in this database, so that no copy writes, lists or deletes it. */
        readonly isHome: (table: Table, row: Row) => boolean;
        /** The client's predictions to confirm or rebase. */
        readonly prediction?: Prediction;
        /** Notify a relay of confirmed mutations grouped by origin after commit. */
        readonly confirmed?: (origins: ReadonlyMap<string, readonly string[]>) => void;
        /** Open the machine-bound values a fenced source sealed to this replica. */
        readonly open?: (table: Table, row: Row) => Promise<Row>;
        /** Rebuild the replica when a reshaped page moves its subscription's parameters. */
        readonly reshape?: (subscription: SubscriptionRecord) => Replica;
        /** The clock for storing the rows of closed queries, absent to delete the rows. */
        readonly storageClock?: Pick<Clock, "now">;
    };

/** The inspection of a replica. */
export interface ReplicaInspection {
    /** The replica's name. */
    readonly name: string;
    /** The scope it replicates. */
    readonly scope: string;
    /** The recorded source position. */
    readonly position?: LogPosition;
    /** The home position, absent when the source is the home. */
    readonly origin?: LogPosition;
    /** Whether its tables have the replicated layout. */
    readonly isLaidOut: boolean;
    /** The subscription it completed a run of, absent for a replica without a subscription. */
    readonly subscription?: SubscriptionRecord;
    /** The staged pages. */
    readonly staged: number;
    /** The aggregate groups it retains. */
    readonly results: number;
    /** The rows it leaves out, as this release cannot read them. */
    readonly gaps: number;
}

/** A value a condition matches a column by. */
type Entry = string | number | boolean | { readonly isNull: true };

/** Report whether a value is an entry a condition matches a column by. */
function isEntry(value: unknown): value is Entry {
    return (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        (typeof value === "object" && value !== null && "isNull" in value)
    );
}
