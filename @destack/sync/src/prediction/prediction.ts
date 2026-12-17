import { ReplicaSet } from "../replica/set.ts";
import { replicaPosition, type Reflection } from "../replica/table.ts";
import {
    and,
    asc,
    desc,
    eq,
    inArray,
    gte,
    max,
    ne,
    sql,
    TABLE,
    Table,
    Key,
    type LogPosition,
    type LogId,
    Change,
    describeLog,
} from "@destack/db";
import { type DatabaseConnection, ChangeSet, type RowChange } from "@destack/db/database";
import { Notify } from "@destack/environment";
import { JsonValue, present, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { Call, type Mutation } from "../call/index.ts";
import type { Page } from "../query/page.ts";
import { mutation, layer, checkout, MUTATION_STATES, type Refusal } from "./table.ts";

/** A layer's predicted rows before and after, as its JSON text has them. */
const LayerChanges = schema.array(
    schema.object({
        /** The row's table, by SQL name. */
        table: schema.string().min(1),
        /** The row before the layer, null for a row it creates. */
        before: schema.jsonObject().nullable(),
        /** The row after the layer, null for a row it removes. */
        after: schema.jsonObject().nullable(),
    }),
);

/** The tables a layer reads or writes, as its JSON text has them. */
const LayerTables = schema.array(schema.string());

/** The state of a mutation, settled once its replica reflects its execution and drops it. */
export type MutationState =
    | {
          /** Queued, executed on the server, or settled and dropped from the outbox. */
          readonly kind: "queued" | "executed" | "settled";
      }
    | {
          /** Rejected by the server. */
          readonly kind: "rejected";
          /** The failure the server recorded. */
          readonly error: Failure;
      };

/** The rows branches change on the server, as the client's replica has them. */
export interface BranchSource {
    /** The SQL names of the tables that store branches and their rows. */
    readonly tables: readonly string[];
    /** Report whether a branch is open, as the replica has it. */
    readonly isOpen: (transaction: DatabaseConnection, branch: string) => Promise<boolean>;
    /** Write a branch's rows over the replica's. */
    readonly apply: (transaction: DatabaseConnection, branch: string) => Promise<void>;
}

/** A layer of the prediction: a queued mutation, or the checked-out branch's rows. */
type Layer =
    | {
          /** A queued mutation's calls. */
          readonly kind: "mutation";
          /** The mutation. */
          readonly mutation: Mutation;
      }
    | {
          /** A branch's rows. */
          readonly kind: "branch";
          /** The branch's identifier. */
          readonly branch: string;
      };

/** The rebases every client makes by design, which log at debug. */
const EXPECTED_REBASES: ReadonlySet<RebaseReason> = new Set(["snapshot", "staged", "checkout"]);

/** Why a page fails to confirm predictions in place: it diverged, or they read its tables. */
export type ConfirmReason = "diverged" | "read";

/** Why predictions rebase: a page, a checkout, or a reflected, rejected or unfollowed mutation. */
export type RebaseReason =
    | ConfirmReason
    | "snapshot"
    | "staged"
    | "results"
    | "touched"
    | "checkout"
    | "reflected"
    | "rejected"
    | "unfollowed";

/** The outcome of confirming a server page against active prediction layers. */
export type Confirmation =
    | {
          /** The page confirmed in place without reverting or re-predicting. */
          readonly kind: "confirmed";
          /** The mutation identifiers dropped or narrowed in place. */
          readonly ids: readonly string[];
          /** The located mutation identifiers grouped by origin, for relays to forward. */
          readonly origins: ReadonlyMap<string, readonly string[]>;
      }
    | {
          /** The page could not confirm in place; the caller must rebase over it. */
          readonly kind: "rebase";
          /** Why in-place confirmation did not apply. */
          readonly reason: ConfirmReason;
          /** The located mutation identifiers grouped by origin, for relays to forward. */
          readonly origins: ReadonlyMap<string, readonly string[]>;
      };

/** A prediction's calls: a new mutation's, or the latest mutation's calls composed with it. */
export type Predicted<Result> = {
    /** Whether the calls queue as a new mutation or replace the latest mutation's. */
    readonly kind: "add" | "compose";
    /** The calls to queue. */
    readonly calls: readonly Call[];
    /** The prediction's result. */
    readonly result: Result;
    /** The row changes written by the prediction, skipping a log reread when provided. */
    readonly changes?: readonly RowChange[];
};

/** What a client's replica shows over the server's rows: queued mutations and the branch. */
export class Prediction {
    /** The tables predictions change. */
    readonly tables: ReadonlyMap<string, Table>;
    /** Predict a mutation inside a transaction, optionally returning written row changes. */
    readonly #predict: (
        transaction: DatabaseConnection,
        mutation: Mutation,
    ) => Promise<readonly RowChange[] | void>;
    /** Read the tables a call's prediction may read. */
    readonly #reads: (call: Call) => readonly string[];
    /** The rows branches change, absent for a client without branches. */
    readonly #branches: BranchSource | undefined;
    /** Mutations claimed by `send()`, held in memory so `predict()` does not compose into them. */
    readonly #sent = new Set<string>();
    /** Executed mutations awaiting confirmation, held in memory without a write transaction. */
    readonly #executed = new Map<string, LogPosition>();
    /** Signals observers when in-memory acknowledgement state changes without a DB commit. */
    readonly #changed = new Notify();

    /** Predict a queue over some tables. */
    constructor(definition: {
        /** The tables predictions change. */
        readonly tables: readonly Table[];
        /** Predict a mutation inside a transaction, optionally returning written row changes. */
        readonly predict: (
            transaction: DatabaseConnection,
            mutation: Mutation,
        ) => Promise<readonly RowChange[] | void>;
        /** Read the tables a call's prediction may read. */
        readonly reads: (call: Call) => readonly string[];
        /** The rows branches change, absent for a client without branches. */
        readonly branches?: BranchSource;
    }) {
        // store the tables and how calls and branches predict
        this.tables = new Map(definition.tables.map((table) => [table[TABLE].sqlName, table]));
        this.#predict = definition.predict;
        this.#reads = definition.reads;
        this.#branches = definition.branches;
    }

    /** Predict calls on the checked-out branch or main line, queued or composed into the latest. */
    async predict<Result>(
        database: DatabaseConnection,
        id: string,
        origin: string,
        predict: (
            transaction: DatabaseConnection,
            latest: Mutation | undefined,
        ) => Promise<Predicted<Result>>,
        options: {
            /** Whether the mutation goes on the main line even while a branch is checked out. */
            readonly isMainLine?: boolean;
        } = {},
    ): Promise<{ readonly id: string; readonly result: Result }> {
        // predict it, then log it as a new mutation or composed into the latest
        const added = await database.transaction(
            async (transaction) => {
                // place the layer on top of the main line with no branch shown, reading only the top
                const checkedOut = await this.checkedOut(transaction);
                if (checkedOut === undefined) {
                    return await this.#addOnTop(transaction, id, origin, predict);
                }

                // place it on top, or after the main line's below a checked-out branch
                const branch = options.isMainLine === true ? undefined : checkedOut;
                const stack = await this.#stack(transaction, checkedOut);
                const index =
                    branch === undefined && checkedOut !== undefined
                        ? stack.findIndex((entry) => entry.kind === "branch")
                        : stack.length;

                // offer the top mutation to compose into while it is unsent, the origin's and on the line
                const latest =
                    index === stack.length
                        ? await this.#composable(transaction, stack.at(-1), origin, branch)
                        : undefined;

                // revert the layers above it and predict it
                await transaction.log.asReplica(() => this.#revertFrom(transaction, index + 1));
                const recorded = await this.#record(transaction, async (nested) => {
                    const predicted = await predict(nested, latest);

                    return {
                        calls: predicted.calls,
                        result: predicted,
                        ...(predicted.changes === undefined ? {} : { changes: predicted.changes }),
                    };
                });
                const { kind, result } = recorded.value;

                // compose it into the latest mutation, extending its layer
                if (kind === "compose") {
                    const composed = present(latest, "the mutation a prediction composes into");
                    await this.#compose(transaction, composed.id, recorded.calls, recorded.changes);

                    return { id: composed.id, result };
                }

                // queue it as a new mutation, and predict the layers above again on top
                await this.#append(transaction, { id, origin, calls: recorded.calls, branch });
                await transaction.insert(layer).values({
                    key: id,
                    position: index + 1,
                    changes: this.#encode(recorded.changes),
                    tables: this.#tables(recorded.calls, recorded.changes),
                });
                await this.#apply(transaction, stack.slice(index), index + 2, recorded.after);

                return { id, result };
            },
            { constraints: "deferred" },
        );
        Prediction.#scope(database).log.info("destack.prediction.added", {
            "destack.mutation.id": added.id,
            "destack.prediction.kind": added.id === id ? "add" : "compose",
        });

        return added;
    }

    /** Read the checked-out branch, absent on the main line and for a client without branches. */
    async checkedOut(database: DatabaseConnection): Promise<string | undefined> {
        if (this.#branches === undefined) {
            return undefined;
        }
        const [row] = await database.select({ branch: checkout.branch }).from(checkout);

        return row?.branch;
    }

    /** Predict a mutation on top of the main line, composed into the top one or queued after it. */
    async #addOnTop<Result>(
        transaction: DatabaseConnection,
        id: string,
        origin: string,
        predict: (
            transaction: DatabaseConnection,
            latest: Mutation | undefined,
        ) => Promise<Predicted<Result>>,
    ): Promise<{ readonly id: string; readonly result: Result }> {
        // read the highest-positioned mutation for both composition and next-position allocation
        const [top] = await transaction
            .select({
                id: mutation.id,
                position: mutation.position,
                calls: mutation.calls,
                branch: mutation.branch,
                origin: mutation.origin,
                state: mutation.state,
            })
            .from(mutation)
            .orderBy(desc(mutation.position))
            .limit(1);
        const isComposable =
            top !== undefined &&
            top.state === "queued" &&
            !this.#sent.has(top.id) &&
            !this.#executed.has(top.id) &&
            top.origin === origin &&
            top.branch === null;
        const latest = isComposable ? { id: top.id, calls: top.calls, branch: null } : undefined;

        // predict it over every layer
        const recorded = await this.#record(transaction, async (nested) => {
            const predicted = await predict(nested, latest);

            return {
                calls: predicted.calls,
                result: predicted,
                ...(predicted.changes === undefined ? {} : { changes: predicted.changes }),
            };
        });
        const { kind, result } = recorded.value;

        // compose it into the top mutation, extending its layer
        if (kind === "compose") {
            const composed = present(latest, "the mutation a prediction composes into");
            await this.#compose(transaction, composed.id, recorded.calls, recorded.changes);

            return { id: composed.id, result };
        }

        // queue it as a new mutation, reusing the top position read above
        await this.#append(transaction, {
            id,
            origin,
            calls: recorded.calls,
            branch: undefined,
            position: (top?.position ?? 0) + 1,
        });
        await transaction.insert(layer).values({
            key: id,
            position: sql<number>`COALESCE((SELECT MAX(${layer.position}) FROM ${layer}), 0) + 1`,
            changes: this.#encode(recorded.changes),
            tables: this.#tables(recorded.calls, recorded.changes),
        });

        return { id, result };
    }

    /** Show a branch over the main line, or only the main line. */
    async checkout(database: DatabaseConnection, branch: string | undefined): Promise<void> {
        await database.transaction(
            async (transaction) => {
                // rebase over the switched branch
                await this.rebase(
                    transaction,
                    async () => {
                        await transaction.delete(checkout);
                        if (branch !== undefined) {
                            await transaction.insert(checkout).values({ id: 1, branch });
                        }
                    },
                    { reason: "checkout" },
                );
            },
            { constraints: "deferred" },
        );
    }

    /** The last database state whose `layer` rows were cached in memory. */
    #layerState: DatabaseConnection["state"] | undefined;
    /** The commit version of `layer` when `#layerTables` and `#layerChanges` were loaded. */
    #layerVersion: number | undefined;
    /** Cached table lists of active prediction layers. */
    #layerTables: string[][] = [];
    /** Cached decoded row changes of active prediction layers. */
    #layerChanges: RowChange[] = [];

    /** List the tables each layer reads or writes, empty without predictions. */
    async layers(database: DatabaseConnection): Promise<string[][]> {
        // read the table lists inside a transaction
        const version = database.cacheVersions([layer[TABLE].sqlName])?.[0];
        if (version === undefined) {
            const rows = await database
                .select({ tables: layer.tables })
                .from(layer)
                .orderBy(asc(layer.position));

            return rows.map((row) => LayerTables.parse(JSON.parse(row.tables)));
        }
        const cached = await this.#loadLayers(database);

        return cached.tables;
    }

    /** Read each mutation's layer tables by mutation, absent without a layer. */
    async layerTables(
        database: DatabaseConnection,
        ids: readonly string[],
    ): Promise<Map<string, readonly string[]>> {
        const rows = await database
            .select({ key: layer.key, tables: layer.tables })
            .from(layer)
            .where(inArray(layer.key, [...ids]));

        return new Map(rows.map((row) => [row.key, LayerTables.parse(JSON.parse(row.tables))]));
    }

    /** Read each layer's predicted rows before and after, in the order applied. */
    async predicted(database: DatabaseConnection): Promise<RowChange[]> {
        const cached = await this.#loadLayers(database);

        return cached.changes;
    }

    /** Load and cache active prediction layers per commit version of `destack__sync__layer`. */
    async #loadLayers(
        database: DatabaseConnection,
    ): Promise<{ readonly tables: string[][]; readonly changes: RowChange[] }> {
        // reuse the decoded stack while the layer table is safe to cache and unchanged
        const layerName = layer[TABLE].sqlName;
        const version = database.cacheVersions([layerName])?.[0];
        if (
            version !== undefined &&
            this.#layerState === database.state &&
            this.#layerVersion === version
        ) {
            return { tables: this.#layerTables, changes: this.#layerChanges };
        }

        // read and decode all layers once in order
        const rows = await database
            .select({ tables: layer.tables, changes: layer.changes })
            .from(layer)
            .orderBy(asc(layer.position));
        const tables = rows.map((row) => LayerTables.parse(JSON.parse(row.tables)));
        const changes = rows.flatMap((row) => this.#decode(row.changes));
        const after = version !== undefined ? database.cacheVersions([layerName])?.[0] : undefined;
        if (version !== undefined && after === version) {
            this.#layerState = database.state;
            this.#layerVersion = version;
            this.#layerTables = tables;
            this.#layerChanges = changes;
        }

        return { tables, changes };
    }

    /** Confirm an incremental page in place when it repeats bottom layers, else ask to rebase. */
    async confirm(
        transaction: DatabaseConnection,
        page: Page,
        tables: readonly Table[],
        home: LogPosition,
    ): Promise<Confirmation> {
        // read active layers in apply order first
        const listedIds = page.mutations ?? [];
        const active = await transaction
            .select({
                key: layer.key,
                position: layer.position,
                changes: layer.changes,
                tables: layer.tables,
            })
            .from(layer)
            .orderBy(asc(layer.position));

        // read and locate page-listed and active-layer mutations in one query
        const lookupIds =
            active.length === 0
                ? [...listedIds]
                : [...new Set([...listedIds, ...active.map((entry) => entry.key)])];
        const origins = new Map<string, string[]>();
        const listed = new Set(listedIds);
        if (lookupIds.length > 0) {
            const mutationRows = await transaction
                .select({
                    id: mutation.id,
                    origin: mutation.origin,
                    state: mutation.state,
                })
                .from(mutation)
                .where(inArray(mutation.id, lookupIds));
            for (const row of mutationRows) {
                if (listed.has(row.id)) {
                    const list = origins.get(row.origin) ?? [];
                    list.push(row.id);
                    origins.set(row.origin, list);
                    if (row.state === "queued" && !this.#executed.has(row.id)) {
                        this.#executed.set(row.id, home);
                    }
                }
            }
        }
        if (active.length === 0) {
            return { kind: "confirmed", ids: [], origins };
        }

        // decode incoming server changes for replicated tables, keeping encoded JSON for exact comparison
        const tableByName = new Map(tables.map((table) => [table[TABLE].sqlName, table]));
        const incoming = new Map<
            string,
            {
                readonly table: Table;
                readonly operation: "insert" | "update" | "delete";
                readonly encoded: Readonly<Record<string, unknown>>;
            }
        >();
        const touchedTables = new Set<string>();
        for (const change of page.changes) {
            const table = tableByName.get(change.table);
            if (table === undefined) {
                continue;
            }
            const decoded = Table.decode(table, change.row);
            if (Key.isPredefined(table, decoded)) {
                continue;
            }
            touchedTables.add(change.table);
            incoming.set(`${change.table}\0${Key.name(table, decoded)}`, {
                table,
                operation: change.operation,
                encoded: change.row,
            });
        }

        // take the longest bottom prefix of layers executed at or before this page's home position
        //  that either are listed on this page or still carry rows of this replica's tables
        let prefixLength = 0;
        for (const entry of active) {
            const isListed = listed.has(entry.key);
            const position = this.#executed.get(entry.key);
            const isExecutedAt =
                position !== undefined &&
                position.log === home.log &&
                position.epoch === home.epoch &&
                position.sequence <= home.sequence &&
                LayerTables.parse(JSON.parse(entry.tables)).some((name) => tableByName.has(name));
            if (!isListed && !isExecutedAt) {
                break;
            }
            prefixLength += 1;
        }

        // without a confirmed prefix, confirm as a no-op when no active layer touches the page's tables
        if (prefixLength === 0) {
            const hasOverlap = active.some((entry) =>
                LayerTables.parse(JSON.parse(entry.tables)).some((name) => touchedTables.has(name)),
            );
            if (!hasOverlap && !(await this.includes(transaction, home))) {
                return { kind: "confirmed", ids: [], origins };
            }

            return { kind: "rebase", reason: "read", origins };
        }

        // net the prefix's predicted local changes and track any cross-replica rows per layer
        const prefix = active.slice(0, prefixLength);
        const expected = new Map<string, RowChange>();
        const remainingByLayer = new Map<string, RowChange[]>();
        for (const entry of prefix) {
            const decoded = this.#decode(entry.changes);
            const elsewhere: RowChange[] = [];
            for (const change of decoded) {
                const name = change.table[TABLE].sqlName;
                if (tableByName.has(name)) {
                    const row = change.after ?? change.before;
                    if (row !== null) {
                        const key = `${name}\0${Key.name(change.table, row)}`;
                        const prior = expected.get(key);
                        if (prior !== undefined && prior.before === null && change.after === null) {
                            expected.delete(key);
                        } else {
                            expected.set(
                                key,
                                prior === undefined ? change : { ...change, before: prior.before },
                            );
                        }
                    }
                } else {
                    elsewhere.push(change);
                }
            }
            remainingByLayer.set(entry.key, elsewhere);
        }

        // require the page to match the prefix
        if (incoming.size !== expected.size) {
            return { kind: "rebase", reason: "diverged", origins };
        }
        let isExact = true;
        for (const [key, change] of expected) {
            const arrived = incoming.get(key);
            if (arrived === undefined) {
                return { kind: "rebase", reason: "diverged", origins };
            }
            if (change.after === null) {
                if (arrived.operation !== "delete") {
                    return { kind: "rebase", reason: "diverged", origins };
                }
            } else {
                if (arrived.operation === "delete") {
                    return { kind: "rebase", reason: "diverged", origins };
                }
                if (!JsonValue.equals(change.table[TABLE].encode(change.after), arrived.encoded)) {
                    isExact = false;
                }
            }
        }

        // refuse higher layers over confirmed keys
        if (active.length > prefixLength) {
            const incomingKeys = new Set<string>();
            for (const [key, entry] of incoming) {
                const name = entry.table[TABLE].sqlName;
                incomingKeys.add(Prediction.#encodedKey(name, entry.table, entry.encoded) ?? key);
            }
            for (const entry of active.slice(prefixLength)) {
                const entryTables = LayerTables.parse(JSON.parse(entry.tables));
                if (!entryTables.some((name) => touchedTables.has(name))) {
                    continue;
                }
                if (!isExact) {
                    return { kind: "rebase", reason: "diverged", origins };
                }
                if (Prediction.#touchesIncoming(entry.changes, tableByName, incomingKeys)) {
                    return { kind: "rebase", reason: "read", origins };
                }
            }
        }

        // rebase when any confirmed layer wrote a table no other replica follows
        const hasElsewhere = prefix.some(
            (entry) => (remainingByLayer.get(entry.key)?.length ?? 0) > 0,
        );
        if (hasElsewhere) {
            const reflections = await new ReplicaSet(transaction).reflections();
            const replicated = new Set(reflections.flatMap((reflection) => reflection.tables));
            for (const entry of prefix) {
                const elsewhere = remainingByLayer.get(entry.key) ?? [];
                if (elsewhere.some((change) => !replicated.has(change.table[TABLE].sqlName))) {
                    return { kind: "rebase", reason: "read", origins };
                }
            }
        }

        // drop fully confirmed layers and narrow cross-replica layers to their remaining tables
        const dropped: string[] = [];
        for (const entry of prefix) {
            const elsewhere = remainingByLayer.get(entry.key) ?? [];
            if (elsewhere.length === 0) {
                dropped.push(entry.key);
            } else {
                const remainingTables = [
                    ...new Set(elsewhere.map((change) => change.table[TABLE].sqlName)),
                ].toSorted();
                await transaction
                    .update(layer)
                    .set({
                        changes: this.#encode(elsewhere),
                        tables: JSON.stringify(remainingTables),
                    })
                    .where(eq(layer.key, entry.key));
            }
        }
        if (dropped.length > 0) {
            for (const id of dropped) {
                this.#sent.delete(id);
                this.#executed.delete(id);
            }
            await transaction.delete(layer).where(inArray(layer.key, dropped));
            await transaction.delete(mutation).where(inArray(mutation.id, dropped));
            Prediction.#scope(transaction).log.info("destack.prediction.confirmed", {
                "destack.mutation.ids": dropped,
            });
        }

        return { kind: "confirmed", ids: dropped, origins };
    }

    /** Format a table's encoded primary key values for fast overlap checks without decoding. */
    static #encodedKey(
        name: string,
        table: Table,
        encoded: Readonly<Record<string, unknown>>,
    ): string | undefined {
        const key = table[TABLE].key;
        if (key.length === 1) {
            const column = key[0];
            if (column === undefined) {
                return undefined;
            }

            return `${name}\0${String(encoded[column])}`;
        }

        return `${name}\0${key.map((column) => String(encoded[column])).join("\0")}`;
    }

    /** Report whether a layer's stored JSON changes write any key present in incomingKeys. */
    static #touchesIncoming(
        encoded: string,
        tableByName: ReadonlyMap<string, Table>,
        incomingKeys: ReadonlySet<string>,
    ): boolean {
        // scan stored changes using encoded key columns to avoid full-row decodes
        const parsed: unknown = JSON.parse(encoded);
        if (!Array.isArray(parsed)) {
            return false;
        }
        for (const item of parsed) {
            if (typeof item !== "object" || item === null) {
                continue;
            }
            const name: unknown = Reflect.get(item, "table");
            if (typeof name !== "string") {
                continue;
            }
            const table = tableByName.get(name);
            if (table === undefined) {
                continue;
            }
            const raw: unknown = Reflect.get(item, "after") ?? Reflect.get(item, "before");
            if (typeof raw !== "object" || raw === null) {
                continue;
            }
            const key = table[TABLE].key;
            const keyName =
                key.length === 1 && key[0] !== undefined
                    ? `${name}\0${String(Reflect.get(raw, key[0]))}`
                    : `${name}\0${key.map((column) => String(Reflect.get(raw, column))).join("\0")}`;
            if (incomingKeys.has(keyName)) {
                return true;
            }
        }

        return false;
    }

    /** Revert active layers, apply server or queue updates, drop reflected ones and re-predict. */
    async rebase<Result>(
        transaction: DatabaseConnection,
        apply: () => Promise<Result>,
        options: {
            /** Why the predictions rebase. */
            readonly reason: RebaseReason;
            /** Mutation identifiers carried on the page, located before dropping. */
            readonly mutations?: readonly string[];
            /** The home position the mutations executed at. */
            readonly home?: LogPosition;
            /** Mutation identifiers to drop directly when no replica follows their tables. */
            readonly drop?: readonly string[];
        },
    ): Promise<{
        readonly result: Result;
        readonly origins: ReadonlyMap<string, readonly string[]>;
    }> {
        // locate any page mutations and snapshot current layer changes before reverting
        const origins =
            options.mutations !== undefined && options.home !== undefined
                ? await this.#locate(transaction, options.mutations, options.home)
                : new Map<string, readonly string[]>();
        const priorRows = await transaction
            .select({ key: layer.key, changes: layer.changes })
            .from(layer)
            .orderBy(asc(layer.position));
        const priorChanges = new Map(
            priorRows.map((row) => [row.key, this.#decode(row.changes)] as const),
        );

        // log a rebase that re-applies predictions, the expected ones at debug
        if (priorChanges.size > 0) {
            const level = EXPECTED_REBASES.has(options.reason) ? "debug" : "info";
            Prediction.#scope(transaction).log[level]("destack.prediction.rebased", {
                "destack.mutation.ids": [...priorChanges.keys()],
                "destack.prediction.reason": options.reason,
            });
        }

        // revert every active layer, then run the caller's update and drop unfollowed mutations
        await transaction.log.asReplica(() => this.#revertFrom(transaction, 1));
        const result = await apply();
        if (options.drop !== undefined && options.drop.length > 0) {
            for (const id of options.drop) {
                this.#sent.delete(id);
            }
            await transaction.delete(mutation).where(inArray(mutation.id, [...options.drop]));
            Prediction.#scope(transaction).log.info("destack.prediction.settled", {
                "destack.mutation.ids": [...options.drop],
            });
        }

        // drop executed mutations whose written tables are reflected, keeping unreflected cross-replica changes
        const reflections = await new ReplicaSet(transaction).reflections();
        const carried = await this.#drop(transaction, reflections, priorChanges);

        // show the main line once the checked-out branch closes
        let branch = await this.checkedOut(transaction);
        if (
            branch !== undefined &&
            !((await this.#branches?.isOpen(transaction, branch)) ?? true)
        ) {
            await transaction.delete(checkout);
            branch = undefined;
        }

        // predict remaining layers in order, re-applying carried changes for partially reflected ones
        await this.#apply(
            transaction,
            await this.#stack(transaction, branch),
            1,
            undefined,
            carried,
        );

        return { result, origins };
    }

    /** List the layers in apply order: the main line, then the branch's rows and edits. */
    async #stack(transaction: DatabaseConnection, branch: string | undefined): Promise<Layer[]> {
        // read the queue and place the checked-out branch's rows between main-line and branch edits
        const queued = await this.#queued(transaction);

        return [
            ...queued
                .filter((entry) => entry.branch === null)
                .map((entry) => Prediction.#layered(entry)),
            ...(branch === undefined
                ? []
                : [
                      { kind: "branch" as const, branch },
                      ...queued
                          .filter((entry) => entry.branch === branch)
                          .map((entry) => Prediction.#layered(entry)),
                  ]),
        ];
    }

    /** Predict layers in order from a position, continuing each one's changes from the last. */
    async #apply(
        transaction: DatabaseConnection,
        layers: readonly Layer[],
        position: number,
        after: LogId | undefined,
        carried?: ReadonlyMap<string, readonly RowChange[]>,
    ): Promise<void> {
        let cursor = after;
        for (const [index, entry] of layers.entries()) {
            // re-apply carried changes through #record so before-images stay exact without re-running JS
            const remaining =
                entry.kind === "mutation" ? carried?.get(entry.mutation.id) : undefined;
            if (entry.kind === "mutation" && remaining !== undefined) {
                const recorded = await this.#record(transaction, async (nested) => {
                    // write each carried row change into the nested transaction
                    const set = new ChangeSet();
                    for (const change of remaining) {
                        set.write(change);
                    }
                    await set.apply(nested);

                    return { calls: entry.mutation.calls, result: undefined };
                });
                const tables = [
                    ...new Set(remaining.map((change) => change.table[TABLE].sqlName)),
                ].toSorted();
                await transaction.insert(layer).values({
                    key: entry.mutation.id,
                    position: position + index,
                    changes: this.#encode(recorded.changes),
                    tables: JSON.stringify(tables),
                });
                cursor = recorded.after;
                continue;
            }

            // predict the layer
            const recorded = await this.#record(
                transaction,
                async (nested) => {
                    // predict a mutation with its tracked changes, or apply a branch
                    let changes: readonly RowChange[] | undefined;
                    if (entry.kind === "mutation") {
                        const predicted = await this.#predict(nested, entry.mutation);
                        if (predicted !== undefined) {
                            changes = predicted;
                        }
                    }
                    // apply a checked-out branch's rows
                    else {
                        await this.#branches?.apply(nested, entry.branch);
                    }

                    return {
                        calls: entry.kind === "mutation" ? entry.mutation.calls : [],
                        result: undefined,
                        ...(changes === undefined ? {} : { changes }),
                    };
                },
                cursor,
            );
            cursor = recorded.after;

            // store its changes and tables
            await transaction.insert(layer).values({
                key: entry.kind === "mutation" ? entry.mutation.id : entry.branch,
                position: position + index,
                changes: this.#encode(recorded.changes),
                tables: this.#tables(recorded.calls, recorded.changes, entry.kind === "branch"),
            });
        }
    }

    /** Read the top layer's mutation when a prediction may compose into it, else absent. */
    async #composable(
        transaction: DatabaseConnection,
        top: Layer | undefined,
        origin: string,
        branch: string | undefined,
    ): Promise<Mutation | undefined> {
        // take only a mutation layer
        if (top?.kind !== "mutation") {
            return undefined;
        }

        // take it while queued, the origin's and on the same line
        const [row] = await transaction
            .select({ origin: mutation.origin, state: mutation.state, branch: mutation.branch })
            .from(mutation)
            .where(eq(mutation.id, top.mutation.id));
        const isComposable =
            row !== undefined &&
            row.state === "queued" &&
            !this.#sent.has(top.mutation.id) &&
            row.origin === origin &&
            row.branch === (branch ?? null);

        return isComposable ? top.mutation : undefined;
    }

    /** Replace a queued mutation's calls with composed ones, and extend its layer by changes. */
    async #compose(
        transaction: DatabaseConnection,
        id: string,
        calls: readonly Call[],
        changes: readonly RowChange[],
    ): Promise<void> {
        // replace the calls
        await transaction
            .update(mutation)
            .set({ calls: [...calls] })
            .where(eq(mutation.id, id));

        // compose the changes into the layer's, each row before the first and after the last
        const [row] = await transaction
            .select({ changes: layer.changes })
            .from(layer)
            .where(eq(layer.key, id));
        const earlier = this.#decode(present(row, "a queued mutation's layer").changes);
        const composed = Prediction.#composed([...earlier, ...changes]);
        await transaction
            .update(layer)
            .set({ changes: this.#encode(composed), tables: this.#tables(calls, composed) })
            .where(eq(layer.key, id));
    }

    /** Write a layer's changes as JSON text. */
    #encode(changes: readonly RowChange[]): string {
        return JSON.stringify(
            changes.map(({ table, before, after }) => ({
                table: table[TABLE].sqlName,
                before: before === null ? null : table[TABLE].encode(before),
                after: after === null ? null : table[TABLE].encode(after),
            })),
        );
    }

    /** Read a layer's changes from JSON text. */
    #decode(changes: string): RowChange[] {
        return LayerChanges.parse(JSON.parse(changes)).map((change) => {
            const table = this.#table(change.table);

            return {
                table,
                before: change.before === null ? null : Table.decode(table, change.before),
                after: change.after === null ? null : Table.decode(table, change.after),
            };
        });
    }

    /** Find a predicted table by its SQL name. */
    #table(name: string): Table {
        const table = this.tables.get(name);
        if (table === undefined) {
            throw new TypeError(`a prediction changed an unknown table: '${name}'`);
        }

        return table;
    }

    /** Revert the layers from a position up, latest first. */
    async #revertFrom(transaction: DatabaseConnection, position: number): Promise<void> {
        // read the layers, latest first
        const rows = await transaction
            .select({ changes: layer.changes })
            .from(layer)
            .where(gte(layer.position, position))
            .orderBy(desc(layer.position));
        if (rows.length === 0) {
            return;
        }

        // restore each row as it was before the first layer, latest change first
        const inverse = new ChangeSet();
        for (const row of rows) {
            for (const { table, before, after } of this.#decode(row.changes).toReversed()) {
                inverse.write({ table, before: after, after: before });
            }
        }

        // write the restored rows and drop the layers
        await inverse.apply(transaction);
        await transaction.delete(layer).where(gte(layer.position, position));
    }

    /** List a mutation's read set: the tables its calls read or write, by SQL name. */
    #readSet(calls: readonly Call[]): string[] {
        return [...new Set(calls.flatMap((call) => this.#reads(call)))].toSorted();
    }

    /** List the tables a layer reads or writes, with the branch rows' table for a branch. */
    #tables(calls: readonly Call[], changes: readonly RowChange[], isBranch = false): string {
        const tables = new Set([
            ...calls.flatMap((call) => this.#reads(call)),
            ...changes.map((change) => change.table[TABLE].sqlName),
            ...(isBranch && this.#branches !== undefined ? this.#branches.tables : []),
        ]);

        return JSON.stringify([...tables].toSorted());
    }

    /** Run a prediction and read the changes it wrote, with the log id they end at. */
    async #record<Value>(
        transaction: DatabaseConnection,
        predict: (transaction: DatabaseConnection) => Promise<{
            readonly calls: readonly Call[];
            readonly result: Value;
            readonly changes?: readonly RowChange[];
        }>,
        after?: LogId,
    ): Promise<{
        readonly calls: readonly Call[];
        readonly value: Value;
        readonly changes: RowChange[];
        readonly after: LogId | undefined;
    }> {
        // run the prediction after the transaction's earlier writes, skipping log reads when unlogged
        const tables = [...this.tables.values()];
        const loggedTables = tables.filter(
            (table) => !transaction.state.unlogged.has(table[TABLE].sqlName),
        );
        const before =
            after ??
            (loggedTables.length === 0
                ? undefined
                : (await transaction.log.readTransaction({ tables: loggedTables })).after);
        const { calls, result, changes } = await predict(transaction);

        // reuse supplied changes without advancing the log cursor, so later untracked layers reread it
        if (changes !== undefined) {
            return {
                calls,
                value: result,
                changes: Prediction.#composed(
                    changes.filter((change) => this.tables.has(change.table[TABLE].sqlName)),
                ),
                after: undefined,
            };
        }

        // fail loudly when an untracked prediction reads a schema-logged table marked unlogged
        const unlogged = tables.find(
            (table) =>
                describeLog(table) !== undefined &&
                transaction.state.unlogged.has(table[TABLE].sqlName),
        );
        if (unlogged !== undefined) {
            throw new TypeError(
                `prediction cannot record unlogged table '${unlogged[TABLE].sqlName}' from the log`,
            );
        }

        // read every change it wrote, in write order
        const logged = await transaction.log.readTransaction({
            tables,
            ...(before === undefined ? {} : { after: before }),
        });
        const composed = Prediction.#composed(
            logged.changes.map((change) => ({
                table: change.table,
                before: Change.before(change),
                after: Change.after(change),
            })),
        );

        return { calls, value: result, changes: composed, after: logged.after };
    }

    /** Append a mutation after every other. */
    async #append(
        transaction: DatabaseConnection,
        entry: {
            /** The request identifier. */
            readonly id: string;
            /** The party queueing it. */
            readonly origin: string;
            /** The calls. */
            readonly calls: readonly Call[];
            /** The branch the calls are pushed to, absent on the main line. */
            readonly branch: string | undefined;
            /** A precomputed position when the caller already read the top mutation. */
            readonly position?: number;
        },
    ): Promise<void> {
        const position =
            entry.position ??
            ((await transaction.select({ position: max(mutation.position) }).from(mutation))[0]
                ?.position ?? 0) + 1;
        await transaction.insert(mutation).values({
            id: entry.id,
            origin: entry.origin,
            position,
            calls: [...entry.calls],
            branch: entry.branch ?? null,
            error: null,
        });
    }

    /** Read the mutations the server has not rejected, in order. */
    async #queued(
        database: DatabaseConnection,
    ): Promise<{ readonly id: string; readonly calls: Call[]; readonly branch: string | null }[]> {
        return database
            .select({ id: mutation.id, calls: mutation.calls, branch: mutation.branch })
            .from(mutation)
            .where(ne(mutation.state, "rejected"))
            .orderBy(asc(mutation.position));
    }

    /** Read the mutations waiting for the server, in order, with the branch each pushes to. */
    async pending(
        database: DatabaseConnection,
        options: {
            /** The most mutations to read, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<(Mutation & { readonly origin: string; readonly branch?: string })[]> {
        const { pending } = await this.#readPending(database);

        return options.limit === undefined ? pending : pending.slice(0, options.limit);
    }

    /** Read the queued mutations by status. */
    async #readPending(database: DatabaseConnection): Promise<{
        readonly queued: number;
        readonly pending: (Mutation & { readonly origin: string; readonly branch?: string })[];
    }> {
        // evict any in-memory acknowledgements whose log moved to a new epoch
        await this.#evictLost(database);
        const rows = await database
            .select({
                id: mutation.id,
                origin: mutation.origin,
                calls: mutation.calls,
                branch: mutation.branch,
            })
            .from(mutation)
            .where(eq(mutation.state, "queued"))
            .orderBy(asc(mutation.position));
        const filtered =
            this.#executed.size === 0 ? rows : rows.filter((row) => !this.#executed.has(row.id));

        return {
            queued: rows.length,
            pending: filtered.map((row) => ({
                id: row.id,
                origin: row.origin,
                calls: row.calls,
                ...(row.branch === null ? {} : { branch: row.branch }),
            })),
        };
    }

    /** Claim the pending mutations in memory and read them in order, as a push sends them. */
    async send(
        database: DatabaseConnection,
        options: {
            /** The most mutations to send, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<(Mutation & { readonly origin: string; readonly branch?: string })[]> {
        // read the pending mutations without a write transaction, marking them sent in memory
        const rows = await this.pending(database, options);
        for (const row of rows) {
            this.#sent.add(row.id);
        }

        return rows;
    }

    /** Read the pending mutations in order, and count the executed and rejected ones. */
    async inspect(database: DatabaseConnection): Promise<{
        readonly pending: string[];
        readonly executed: number;
        readonly rejected: number;
    }> {
        // evict lost acknowledgements, then read each mutation's state in one pass
        await this.#evictLost(database);
        const rows = await database
            .select({
                id: mutation.id,
                state: mutation.state,
            })
            .from(mutation)
            .orderBy(asc(mutation.position));
        const pending = rows
            .filter((row) => row.state === "queued" && !this.#executed.has(row.id))
            .map((row) => row.id);
        const executed = rows.filter(
            (row) => row.state === "queued" && this.#executed.has(row.id),
        ).length;

        return {
            pending,
            executed,
            rejected: rows.filter((row) => row.state === "rejected").length,
        };
    }

    /** Read the mutations their homes refused, in order. */
    async refused(database: DatabaseConnection): Promise<Refusal[]> {
        const rows = await database
            .select({ id: mutation.id, calls: mutation.calls, error: mutation.error })
            .from(mutation)
            .where(eq(mutation.state, "rejected"))
            .orderBy(mutation.position);

        return rows.map((row) => ({
            id: row.id,
            calls: row.calls,
            error: present(row.error, "a rejected mutation's failure"),
        }));
    }

    /** Follow the mutations their homes refused, in order, yielding each change. */
    async *refusals(
        database: DatabaseConnection,
        signal: AbortSignal,
    ): AsyncGenerator<readonly Refusal[], void> {
        // reread after writes to the mutation table
        const read = mutation[TABLE].sqlName;
        const isWritten = async (tables: ReadonlySet<string>) => tables.has(read);

        // read the refused mutations, yielding each changed list
        let yielded: string | undefined;
        while (!signal.aborted) {
            const { generation } = database.state.commits;
            const refusals = await this.refused(database);
            const listed = refusals.map((refusal) => refusal.id).join(" ");
            if (listed !== yielded) {
                yielded = listed;
                yield refusals;
            }

            // wait for the next such commit
            await database.log.waitUntil(isWritten, signal, { generation, tables: [mutation] });
        }
        signal.throwIfAborted();
    }

    /** Claim the next batch of pending mutations. */
    async next(
        database: DatabaseConnection,
        signal: AbortSignal,
        options: {
            /** The most mutations to send, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<(Mutation & { readonly origin: string; readonly branch?: string })[]> {
        // read the queued mutations once per wakeup
        const mutationName = mutation[TABLE].sqlName;
        const replicaName = replicaPosition[TABLE].sqlName;
        for (;;) {
            const { generation } = database.state.commits;
            const { queued, pending } = await this.#readPending(database);
            if (pending.length > 0) {
                const limited =
                    options.limit === undefined ? pending : pending.slice(0, options.limit);
                for (const row of limited) {
                    this.#sent.add(row.id);
                }

                return limited;
            }

            // sleep until a mutation or position changes
            const tables = queued === 0 ? [mutation] : [mutation, replicaPosition];
            await database.log.waitUntil(
                async (written) =>
                    written.has(mutationName) || (queued > 0 && written.has(replicaName)),
                signal,
                { generation, tables },
            );
        }
    }

    /** Abort signal firing when in-memory acknowledgement state changes without a DB commit. */
    get changed(): AbortSignal {
        return this.#changed.signal;
    }

    /** Record an executed mutation's home position, answering whether it is already reflected. */
    async acknowledge(
        database: DatabaseConnection,
        id: string,
        position: LogPosition,
    ): Promise<boolean> {
        // record the position in memory for a replica's later page to settle without a write transaction
        this.#sent.delete(id);
        this.#executed.set(id, position);
        this.#changed.notify();

        // settle it at once when every replica of its written tables already reflects it;
        //  skip when a page already confirmed and dropped the mutation before the push answer arrived
        const [acknowledged] = await database
            .select({ calls: mutation.calls })
            .from(mutation)
            .where(eq(mutation.id, id));
        if (acknowledged === undefined) {
            this.#executed.delete(id);

            return true;
        }

        // wait for the tables its layer reads or writes, else the tables its calls read
        const [written = []] = (await this.layerTables(database, [id])).values();
        const tables = written.length > 0 ? written : this.#readSet(acknowledged.calls);
        const reflections = await new ReplicaSet(database).reflections();
        // skip a mutation a page already confirmed
        if (!this.#executed.has(id)) {
            return true;
        }
        const { replicas, late } = Prediction.#replicas(position, tables, reflections);
        const isReflected = replicas.length > 0 && late.length === 0;
        Prediction.#scope(database).log.info("destack.prediction.acknowledged", {
            "destack.mutation.id": id,
            "destack.prediction.tables": tables,
            "destack.prediction.late": late.map(
                ({ name, scope, position: at }) =>
                    `${name} ${scope} ${at === undefined ? "unplaced" : `${at.log}:${at.epoch}:${String(at.sequence)}`}`,
            ),
            ...Prediction.#position(position),
        });
        if (isReflected) {
            if (database.driver.transaction !== undefined) {
                await this.rebase(database, async () => {}, { reason: "reflected" });
            } else {
                await database.transaction(
                    (tx) => this.rebase(tx, async () => {}, { reason: "reflected" }),
                    { constraints: "deferred" },
                );
            }
        }

        return isReflected;
    }

    /** Record the home position of page-listed mutations, answering their ids grouped by origin. */
    async #locate(
        transaction: DatabaseConnection,
        ids: readonly string[],
        home: LogPosition,
    ): Promise<Map<string, string[]>> {
        // skip when the page lists no mutations
        const origins = new Map<string, string[]>();
        if (ids.length === 0) {
            return origins;
        }

        // read matching mutations, group by origin for relays, and locate unexecuted ones in memory
        const rows = await transaction
            .select({ id: mutation.id, origin: mutation.origin, state: mutation.state })
            .from(mutation)
            .where(inArray(mutation.id, [...ids]));
        for (const row of rows) {
            const list = origins.get(row.origin) ?? [];
            list.push(row.id);
            origins.set(row.origin, list);
            if (row.state === "queued" && !this.#executed.has(row.id)) {
                this.#executed.set(row.id, home);
            }
        }

        return origins;
    }

    /** Drop reflected executed mutations, returning unreflected cross-replica changes. */
    async #drop(
        transaction: DatabaseConnection,
        reflections: readonly Reflection[],
        priorChanges: ReadonlyMap<string, readonly RowChange[]>,
    ): Promise<Map<string, RowChange[]>> {
        // skip querying when no mutations have been acknowledged in memory
        const carried = new Map<string, RowChange[]>();
        if (this.#executed.size === 0) {
            return carried;
        }
        const executed = await transaction
            .select({
                id: mutation.id,
                calls: mutation.calls,
            })
            .from(mutation)
            .where(inArray(mutation.id, [...this.#executed.keys()]));
        if (executed.length === 0) {
            return carried;
        }

        // drop mutations whose written tables are all reflected; carry only unreflected tables' changes
        const reflected: { readonly id: string; readonly tables: readonly string[] }[] = [];
        for (const row of executed) {
            const position = present(
                this.#executed.get(row.id),
                "an executed mutation's home position",
            );
            const prior = priorChanges.get(row.id);
            const writtenTables =
                prior !== undefined && prior.length > 0
                    ? [...new Set(prior.map((change) => change.table[TABLE].sqlName))]
                    : this.#readSet(row.calls);
            const { replicas, late } = Prediction.#replicas(position, writtenTables, reflections);
            // drop mutations whose written tables are all reflected
            if (replicas.length > 0 && late.length === 0) {
                reflected.push({ id: row.id, tables: writtenTables });
            }
            // keep only changes for lagging tables when some other tables of this mutation are already reflected
            else if (prior !== undefined && prior.length > 0 && late.length > 0) {
                const lateTables = new Set(late.flatMap((replica) => replica.tables));
                const remaining = prior.filter((change) =>
                    lateTables.has(change.table[TABLE].sqlName),
                );
                if (remaining.length === 0) {
                    reflected.push({ id: row.id, tables: writtenTables });
                } else {
                    carried.set(row.id, remaining);
                }
            }
        }
        if (reflected.length > 0) {
            const ids = reflected.map((row) => row.id);
            for (const id of ids) {
                this.#sent.delete(id);
                this.#executed.delete(id);
            }
            await transaction.delete(mutation).where(inArray(mutation.id, ids));
            Prediction.#scope(transaction).log.info("destack.prediction.dropped", {
                "destack.mutation.ids": ids,
                "destack.prediction.tables": [...new Set(reflected.flatMap((row) => row.tables))],
            });
        }

        return carried;
    }

    /** Record the server's rejection of a mutation. */
    async reject(database: DatabaseConnection, id: string, error: Failure): Promise<void> {
        // release in-memory tracking and mark the mutation rejected
        this.#sent.delete(id);
        this.#executed.delete(id);
        Prediction.#scope(database).log.info("destack.prediction.rejected", {
            "destack.mutation.id": id,
            ...Failure.attributes(error),
        });
        await database
            .update(mutation)
            .set({ state: "rejected", error })
            .where(eq(mutation.id, id));
    }

    /** Report whether a position includes an executed mutation's changes. */
    includes(_transaction: DatabaseConnection, position: LogPosition): Promise<boolean> {
        // check in-memory acknowledgements without hitting SQLite
        for (const acknowledged of this.#executed.values()) {
            if (
                acknowledged.log === position.log &&
                acknowledged.epoch === position.epoch &&
                acknowledged.sequence <= position.sequence
            ) {
                return Promise.resolve(true);
            }
        }

        return Promise.resolve(false);
    }

    /** Evict in-memory acknowledgements whose log moved to another epoch so they push again. */
    async #evictLost(database: DatabaseConnection): Promise<void> {
        // skip when no in-memory acknowledgements are held
        if (this.#executed.size === 0) {
            return;
        }
        const reflections = await new ReplicaSet(database).reflections();
        for (const [id, position] of this.#executed) {
            const reflectsLog = reflections.some(
                (reflection) => reflection.position?.log === position.log,
            );
            const reflectsEpoch = reflections.some(
                (reflection) =>
                    reflection.position?.log === position.log &&
                    reflection.position.epoch === position.epoch,
            );
            if (reflectsLog && !reflectsEpoch) {
                this.#executed.delete(id);
            }
        }
    }

    /** Read mutations' outcomes in one statement. */
    async outcomes(
        database: DatabaseConnection,
        ids: readonly string[],
    ): Promise<ReadonlyMap<string, MutationState>> {
        const rows = await database
            .select({ id: mutation.id, state: mutation.state, error: mutation.error })
            .from(mutation)
            .where(inArray(mutation.id, [...ids]));
        const states = new Map(rows.map((row) => [row.id, row]));

        return new Map(ids.map((id) => [id, Prediction.#mutationState(states.get(id))]));
    }

    /** Read the origins with queued mutations. */
    async origins(database: DatabaseConnection): Promise<Set<string>> {
        const rows = await database.selectDistinct({ origin: mutation.origin }).from(mutation);

        return new Set(rows.map((row) => row.origin));
    }

    /** Remove a mutation its home refused, once its person dismisses it. */
    async dismiss(database: DatabaseConnection, id: string): Promise<void> {
        await database
            .delete(mutation)
            .where(and(eq(mutation.id, id), eq(mutation.state, "rejected")));
    }

    /** Layer a queued mutation's calls. */
    static #layered(queued: Mutation): Layer {
        return { kind: "mutation", mutation: queued };
    }

    /** Compose row changes in order: each row before the first and after the last. */
    static #composed(changes: readonly RowChange[]): RowChange[] {
        // write each change into one set, folding rewrites of a row
        const set = new ChangeSet();
        for (const change of changes) {
            set.write(change);
        }

        return [...set.changes];
    }

    /** Read the telemetry scope of a database's environment. */
    static #scope(database: DatabaseConnection): TelemetryScope {
        return TelemetryScope.of(import.meta.destack.package, database.state.environment.telemetry);
    }

    /** Read a position's telemetry attributes. */
    static #position(position: LogPosition): Record<string, string | number> {
        return {
            "destack.prediction.log": position.log,
            "destack.prediction.epoch": position.epoch,
            "destack.prediction.sequence": position.sequence,
        };
    }

    /** List the replicas of a mutation's log and read set, and those yet to reach it. */
    static #replicas(
        position: LogPosition,
        tables: readonly string[],
        reflections: readonly Reflection[],
    ): { readonly replicas: Reflection[]; readonly late: Reflection[] } {
        const replicas = reflections.filter(
            (reflection) =>
                (reflection.position === undefined || reflection.position.log === position.log) &&
                reflection.tables.some((table) => tables.includes(table)),
        );
        const late = replicas.filter(
            (reflection) =>
                !(
                    reflection.position?.log === position.log &&
                    reflection.position.epoch === position.epoch &&
                    reflection.position.sequence >= position.sequence
                ),
        );

        return { replicas, late };
    }

    /** Read a mutation's state from its row, settled once the outbox dropped it. */
    static #mutationState(
        row:
            | {
                  readonly state: (typeof MUTATION_STATES)[number];
                  readonly error: Failure | null;
              }
            | undefined,
    ): MutationState {
        // read a settled mutation
        if (row === undefined) {
            return { kind: "settled" };
        }
        // read a rejected one with its failure
        else if (row.state === "rejected") {
            return { kind: "rejected", error: present(row.error, "a rejected mutation's failure") };
        }
        // read any other state
        else {
            return { kind: row.state };
        }
    }
}
