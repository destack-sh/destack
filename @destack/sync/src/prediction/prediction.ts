import { ReplicaSet } from "../replica/set.ts";
import { replicaKey, replicaPosition, type Reflection } from "../replica/table.ts";
import {
    and,
    asc,
    count,
    desc,
    eq,
    inArray,
    gte,
    lte,
    max,
    ne,
    sql,
    Key,
    TABLE,
    type SQL,
    Table,
    type LogPosition,
    type LogId,
    Change,
} from "@destack/db";
import { type DatabaseConnection, ChangeSet, type RowChange } from "@destack/db/database";
import { canonicalize, present, schema, type JsonObject } from "@destack/schema";
import type { Page } from "../query/page.ts";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { Call, type Mutation } from "../call/index.ts";
import {
    mutation,
    layer,
    checkout,
    MUTATION_STATES,
    type MutationRow,
    type Refusal,
} from "./table.ts";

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
          /** Queued, sent, executed on the server, or settled and dropped from the outbox. */
          readonly kind: "queued" | "sent" | "executed" | "settled";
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
    async add<Result>(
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
                // revert, switch the branch shown, and predict again
                await transaction.log.asReplica(() => this.revert(transaction));
                await transaction.delete(checkout);
                if (branch !== undefined) {
                    await transaction.insert(checkout).values({ id: 1, branch });
                }
                await this.replay(transaction);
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
        const cached = await this.#loadLayers(database);

        return cached.tables;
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

    /** Revert every layer, latest first, in a transaction deferring its constraints. */
    async revert(transaction: DatabaseConnection): Promise<void> {
        // skip reverting when no prediction layers exist
        if ((await this.#loadLayers(transaction)).tables.length === 0) {
            return;
        }

        await this.#revertFrom(transaction, 1);
    }

    /** Drop the reflected mutations, predict the stack again, and count its layers. */
    async replay(transaction: DatabaseConnection): Promise<number> {
        // drop the reflected mutations
        await this.#drop(transaction);

        // show the main line once the checked-out branch closes
        let branch = await this.checkedOut(transaction);
        if (
            branch !== undefined &&
            !((await this.#branches?.isOpen(transaction, branch)) ?? true)
        ) {
            await transaction.delete(checkout);
            branch = undefined;
        }

        // predict every layer in order
        const stack = await this.#stack(transaction, branch);
        await this.#apply(transaction, stack, 1, undefined);

        return stack.length;
    }

    /** Read the page rows that confirm whole layers, absent unless the other layers still hold. */
    async confirmations(
        transaction: DatabaseConnection,
        changes: Page["changes"],
    ): Promise<Map<string, JsonObject | null> | undefined> {
        // read the layers in order, each with its changes and read tables
        const stored = await transaction
            .select({ changes: layer.changes, tables: layer.tables })
            .from(layer)
            .orderBy(asc(layer.position));

        // NOTE #Performance: parses every layer per page; keep the stack's row images if pending grows large
        const layers = stored.map((row) => {
            const parsed = LayerChanges.parse(JSON.parse(row.changes));

            return {
                keys: parsed.map((change) =>
                    this.#key(
                        change.table,
                        present(change.after ?? change.before, "a predicted row's image"),
                    ),
                ),
                afters: parsed.map((change) => change.after),
                isSettled:
                    parsed.length > 0 &&
                    parsed.every(
                        (change) => canonicalize(change.before) === canonicalize(change.after),
                    ),
                tables: LayerTables.parse(JSON.parse(row.tables)),
            };
        });

        // map each predicted row to the stack's last image of it
        const images = new Map<string, JsonObject | null>();
        for (const each of layers) {
            for (const [index, key] of each.keys.entries()) {
                images.set(key, each.afters[index] ?? null);
            }
        }

        // take each page row repeating the stack's image, refusing one that diverges
        const rows = new Map<string, JsonObject | null>();
        const written = new Set<string>();
        const others = new Set<string>();
        for (const change of changes) {
            const key = this.tables.has(change.table)
                ? this.#key(change.table, change.row)
                : undefined;
            const after = change.operation === "delete" ? null : change.row;
            // confirm a predicted row to the same image
            if (key !== undefined && images.has(key)) {
                if (
                    change.concealed !== undefined ||
                    canonicalize(images.get(key) ?? null) !== canonicalize(after)
                ) {
                    return Prediction.#rebase(transaction, "diverged", [change.table]);
                }
                rows.set(key, after);
                written.add(change.table);
            }
            // note another row's table
            else {
                others.add(change.table);
            }
        }

        // confirm the settled layers and those the page repeats whole, refusing one it repeats in part
        const repeated = layers.map(
            (each) => each.keys.length > 0 && each.keys.every((key) => rows.has(key)),
        );
        const confirmed = layers.map((each, index) => each.isSettled || repeated[index] === true);
        const isPartial = layers.some(
            (each, index) => confirmed[index] !== true && each.keys.some((key) => rows.has(key)),
        );
        if (isPartial) {
            return Prediction.#rebase(transaction, "partial", []);
        }

        // refuse a remaining layer reading another row's table, or a confirmed table below a later confirmation
        const last = repeated.lastIndexOf(true);
        const blocking = layers.find(
            (each, index) =>
                confirmed[index] !== true &&
                each.tables.some(
                    (table) => others.has(table) || (index < last && written.has(table)),
                ),
        );

        return blocking === undefined
            ? rows
            : Prediction.#rebase(transaction, "read", blocking.tables);
    }

    /** Settle confirmed rows under the stack, then drop the reflected mutations. */
    async confirm(
        transaction: DatabaseConnection,
        rows: ReadonlyMap<string, JsonObject | null>,
    ): Promise<number> {
        // start each layer's first write of a confirmed row from that row
        const layers = await transaction
            .select({ key: layer.key, changes: layer.changes })
            .from(layer)
            .orderBy(asc(layer.position));
        const rebased = new Set<string>();
        for (const row of layers) {
            const changes = LayerChanges.parse(JSON.parse(row.changes));
            const next = changes.map((change) => {
                // start the first write of a confirmed row from that row
                const key = this.#key(
                    change.table,
                    present(change.after ?? change.before, "a predicted row's image"),
                );
                const isFirst = rows.has(key) && !rebased.has(key);
                rebased.add(key);

                return isFirst ? { ...change, before: rows.get(key) ?? null } : change;
            });

            // write them back when any changed
            if (next.some((change, index) => change !== changes[index])) {
                await transaction
                    .update(layer)
                    .set({ changes: JSON.stringify(next) })
                    .where(eq(layer.key, row.key));
            }
        }

        return await this.#settle(transaction);
    }

    /** Drop the reflected mutations in place, else rebase the stack and count its layers. */
    async #settle(transaction: DatabaseConnection): Promise<number> {
        // drop the reflected mutations
        const dropped = await this.#drop(transaction);
        if (dropped.length === 0) {
            return 0;
        }

        // drop their layers in place while each repeats the rows under it
        const layers = await transaction
            .select({ changes: layer.changes })
            .from(layer)
            .where(inArray(layer.key, dropped));
        const isSettled = layers.every((row) =>
            LayerChanges.parse(JSON.parse(row.changes)).every(
                (change) => canonicalize(change.before) === canonicalize(change.after),
            ),
        );
        if (isSettled) {
            await transaction.delete(layer).where(inArray(layer.key, dropped));

            return 0;
        }

        // otherwise revert the stack and predict the rest again
        await transaction.log.asReplica(() => this.revert(transaction));

        return await this.replay(transaction);
    }

    /** Key a row of a predicted table by its SQL name and primary key values. */
    #key(name: string, row: JsonObject): string {
        const primary = this.#table(name)[TABLE].key;

        return canonicalize([name, ...primary.map((column) => row[column] ?? null)]);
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
    ): Promise<void> {
        let cursor = after;
        for (const [index, entry] of layers.entries()) {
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
        // run the prediction after the transaction's earlier writes
        const tables = [...this.tables.values()];
        const before = after ?? (await transaction.log.readTransaction({ tables })).after;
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

        // read every change it wrote, in write order
        const logged = await transaction.log.readTransaction({ tables, after: before });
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
            log: null,
            epoch: null,
            sequence: null,
            error: null,
        });
    }

    /** Read the mutations to predict in order: unrejected, and not yet reflected by their rows. */
    async #queued(
        database: DatabaseConnection,
    ): Promise<{ readonly id: string; readonly calls: Call[]; readonly branch: string | null }[]> {
        // read the unrejected mutations in order
        const rows = await database
            .select({
                id: mutation.id,
                calls: mutation.calls,
                branch: mutation.branch,
                log: mutation.log,
                epoch: mutation.epoch,
                sequence: mutation.sequence,
                rows: mutation.rows,
            })
            .from(mutation)
            .where(ne(mutation.state, "rejected"))
            .orderBy(asc(mutation.position));

        // read the replicas including the executed mutations' rows once, by table and key
        const reflections = await new ReplicaSet(database).reflections();
        const keys = rows.flatMap((row) => (row.rows ?? []).map((written) => written.key));
        const included =
            keys.length === 0
                ? []
                : await database
                      .select({
                          name: replicaKey.name,
                          scope: replicaKey.scope,
                          table: replicaKey.table,
                          key: replicaKey.key,
                      })
                      .from(replicaKey)
                      .where(inArray(replicaKey.key, [...new Set(keys)]));
        const includers = Map.groupBy(included, (each) => canonicalize([each.table, each.key]));

        // leave out an executed mutation whose rows the replicas already reflect
        return rows.flatMap((row) => {
            const position =
                row.log === null || row.epoch === null || row.sequence === null
                    ? undefined
                    : { log: row.log, epoch: row.epoch, sequence: row.sequence };
            const isReflected =
                position !== undefined &&
                row.rows !== null &&
                Prediction.#isReflected(position, row.rows, includers, reflections);

            return isReflected ? [] : [{ id: row.id, calls: row.calls, branch: row.branch }];
        });
    }

    /** Read the mutations waiting for the server, in order, with the branch each pushes to. */
    async pending(
        database: DatabaseConnection,
        options: {
            /** The most mutations to read, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<(Mutation & { readonly origin: string; readonly branch?: string })[]> {
        const query = database
            .select({
                id: mutation.id,
                origin: mutation.origin,
                calls: mutation.calls,
                branch: mutation.branch,
            })
            .from(mutation)
            .where(Prediction.#pending())
            .orderBy(asc(mutation.position));
        const rows = await (options.limit === undefined ? query : query.limit(options.limit));

        return rows.map((row) => ({
            id: row.id,
            origin: row.origin,
            calls: row.calls,
            ...(row.branch === null ? {} : { branch: row.branch }),
        }));
    }

    /** Mark the pending mutations sent and read them in order, as a push sends them. */
    async send(
        database: DatabaseConnection,
        options: {
            /** The most mutations to send, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<(Mutation & { readonly origin: string; readonly branch?: string })[]> {
        return database.transaction(async (transaction) => {
            // claim the pending mutations in one statement so no prediction composes into them
            const selected = transaction
                .select({ id: mutation.id })
                .from(mutation)
                .where(Prediction.#pending())
                .orderBy(asc(mutation.position));
            const bounded = options.limit === undefined ? selected : selected.limit(options.limit);
            const rows = await transaction
                .update(mutation)
                .set({ state: "sent" })
                .where(inArray(mutation.id, bounded))
                .returning({
                    id: mutation.id,
                    origin: mutation.origin,
                    calls: mutation.calls,
                    branch: mutation.branch,
                    position: mutation.position,
                });
            rows.sort((left, right) => left.position - right.position);

            return rows.map((row) => ({
                id: row.id,
                origin: row.origin,
                calls: row.calls,
                ...(row.branch === null ? {} : { branch: row.branch }),
            }));
        });
    }

    /** Read the pending mutations in order, and count the executed and rejected ones. */
    async inspect(database: DatabaseConnection): Promise<{
        readonly pending: string[];
        readonly executed: number;
        readonly rejected: number;
    }> {
        // read each mutation's state in one pass, with pending as the push reads it
        const rows = await database
            .select({
                id: mutation.id,
                state: mutation.state,
                isPending:
                    sql<number>`CASE WHEN ${Prediction.#pending()} THEN 1 ELSE 0 END`.mapWith(
                        Number,
                    ),
            })
            .from(mutation)
            .orderBy(asc(mutation.position));
        const pending = rows.filter((row) => row.isPending === 1).map((row) => row.id);

        return {
            pending,
            executed: rows.filter((row) => row.isPending === 0 && row.state === "executed").length,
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

    /** Wait until a committed mutation is pending. */
    async wait(database: DatabaseConnection, signal: AbortSignal): Promise<void> {
        // check pending and queued counts in one statement, sleeping on the minimal table set
        const pending = Prediction.#pending();
        const mutationName = mutation[TABLE].sqlName;
        const replicaName = replicaPosition[TABLE].sqlName;
        for (;;) {
            const { generation } = database.state.commits;
            const [counts] = await database
                .select({
                    pending: Prediction.#countWhen(pending),
                    queued: count(),
                })
                .from(mutation)
                .where(ne(mutation.state, "rejected"));
            const { pending: pendingCount, queued } = present(counts, "a mutation count's row");
            if (pendingCount > 0) {
                return;
            }
            const tables = queued === 0 ? [mutation] : [mutation, replicaPosition];
            await database.log.waitUntil(
                async (written) =>
                    written.has(mutationName) || (queued > 0 && written.has(replicaName)),
                signal,
                { generation, tables },
            );
        }
    }

    /** Record where a sent mutation's home executed it, as a page shows before its push answers. */
    async locate(
        transaction: DatabaseConnection,
        id: string,
        position: LogPosition,
    ): Promise<void> {
        // record the position and the rows, so the stack leaves the mutation out once reflected
        const rows = await this.#rows(transaction, id);
        await transaction
            .update(mutation)
            .set({ log: position.log, epoch: position.epoch, sequence: position.sequence, rows })
            .where(eq(mutation.id, id));
    }

    /** Record an executed mutation's home position, settling it once every replica reflects it. */
    async acknowledge(
        transaction: DatabaseConnection,
        id: string,
        position: LogPosition,
    ): Promise<void> {
        // record the position and the rows the prediction wrote, for a replica's later page to settle
        const rows = await this.#rows(transaction, id);
        await transaction
            .update(mutation)
            .set({
                state: "executed",
                log: position.log,
                epoch: position.epoch,
                sequence: position.sequence,
                rows,
            })
            .where(eq(mutation.id, id));

        // settle it at once when every replica of the tables it reads already reflects it
        const [acknowledged] = await transaction
            .select({ calls: mutation.calls })
            .from(mutation)
            .where(eq(mutation.id, id));
        const tables = this.#readSet(present(acknowledged, `mutation '${id}'`).calls);
        const reflections = await new ReplicaSet(transaction).reflections();
        const { replicas, late } = Prediction.#replicas(position, tables, reflections);
        const isReflected = replicas.length > 0 && late.length === 0;
        Prediction.#scope(transaction).log.info("destack.prediction.acknowledged", {
            "destack.mutation.id": id,
            "destack.prediction.tables": tables,
            "destack.prediction.late": late.map(
                ({ name, scope, position: at }) =>
                    `${name} ${scope} ${at === undefined ? "unplaced" : `${at.log}:${at.epoch}:${String(at.sequence)}`}`,
            ),
            ...Prediction.#position(position),
        });
        if (isReflected) {
            await this.#settle(transaction);
        }
    }

    /** Read the rows a mutation's prediction wrote, by table and key. */
    async #rows(transaction: DatabaseConnection, id: string): Promise<MutationRow[]> {
        const [predicted] = await transaction
            .select({ changes: layer.changes })
            .from(layer)
            .where(eq(layer.key, id));

        return (predicted === undefined ? [] : this.#decode(predicted.changes)).map(
            ({ table, before, after }) => ({
                table: table[TABLE].sqlName,
                key: Key.name(table, present(after ?? before, "a predicted row's image")),
                isRemoved: after === null,
            }),
        );
    }

    /** Drop the executed mutations every replica of their tables reflects, and log them. */
    async #drop(transaction: DatabaseConnection): Promise<string[]> {
        // read the executed mutations
        const executed = await transaction
            .select({
                id: mutation.id,
                calls: mutation.calls,
                log: mutation.log,
                epoch: mutation.epoch,
                sequence: mutation.sequence,
            })
            .from(mutation)
            .where(eq(mutation.state, "executed"));
        if (executed.length === 0) {
            return [];
        }

        // take those every replica of the tables they read reached
        const reflections = await new ReplicaSet(transaction).reflections();
        const reflected = executed.flatMap((row) => {
            // read its position and read set
            const position = {
                log: present(row.log, "an executed mutation's log"),
                epoch: present(row.epoch, "an executed mutation's epoch"),
                sequence: present(row.sequence, "an executed mutation's sequence"),
            };
            const tables = this.#readSet(row.calls);

            // take it once its replicas all reached the position
            const { replicas, late } = Prediction.#replicas(position, tables, reflections);

            return replicas.length > 0 && late.length === 0 ? [{ id: row.id, tables }] : [];
        });
        if (reflected.length === 0) {
            return [];
        }

        // drop them
        const ids = reflected.map((row) => row.id);
        await transaction.delete(mutation).where(inArray(mutation.id, ids));
        Prediction.#scope(transaction).log.info("destack.prediction.dropped", {
            "destack.mutation.ids": ids,
            "destack.prediction.tables": [...new Set(reflected.flatMap((row) => row.tables))],
        });

        return ids;
    }

    /** Settle executed mutations at once, as no replica would confirm their changes. */
    async settle(transaction: DatabaseConnection, ids: readonly string[]): Promise<void> {
        // revert every layer once, drop the mutations, and predict the rest again once
        if (ids.length === 0) {
            return;
        }
        Prediction.#scope(transaction).log.info("destack.prediction.settled", {
            "destack.mutation.ids": [...ids],
        });
        await transaction.log.asReplica(() => this.revert(transaction));
        await transaction.delete(mutation).where(inArray(mutation.id, [...ids]));
        await this.replay(transaction);
    }

    /** Record the server's rejection of a mutation. */
    async reject(database: DatabaseConnection, id: string, error: Failure): Promise<void> {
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
    async includes(transaction: DatabaseConnection, position: LogPosition): Promise<boolean> {
        const [recorded] = await transaction
            .select({ id: mutation.id })
            .from(mutation)
            .where(Prediction.#acknowledged(position))
            .limit(1);

        return recorded !== undefined;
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

    /** Match the mutations to push: unexecuted, or executed at an epoch the log's replicas left. */
    static #pending(): SQL {
        // push a queued or sent mutation, or an executed one at an epoch no replica of its log reflects
        const isUnexecuted = inArray(mutation.state, ["queued", "sent"]);
        const isLost = sql`${eq(mutation.state, "executed")} AND ${ReplicaSet.reflects(mutation.log)} AND NOT ${ReplicaSet.reflects(mutation.log, mutation.epoch)}`;

        return sql`(${isUnexecuted} OR (${isLost}))`;
    }

    /** Log why a page rebases the layers instead of confirming them, and answer absent. */
    static #rebase(
        transaction: DatabaseConnection,
        reason: "diverged" | "read" | "partial",
        tables: readonly string[],
    ): undefined {
        Prediction.#scope(transaction).log.debug("destack.prediction.rebased", {
            "destack.prediction.reason": reason,
            "destack.prediction.tables": [...tables],
        });

        return undefined;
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

    /** Tell whether each kept row's replicas reached a position, and none has a removed row. */
    static #isReflected(
        position: LogPosition,
        rows: readonly MutationRow[],
        includers: ReadonlyMap<
            string,
            readonly { readonly name: string; readonly scope: string }[]
        >,
        reflections: readonly Reflection[],
    ): boolean {
        // require a reached includer of each kept row and no includer of a removed one, never reflecting no rows
        return (
            rows.length > 0 &&
            rows.every((row) => {
                const included = includers.get(canonicalize([row.table, row.key])) ?? [];
                const isReached = included.every((each) => {
                    const reflection = reflections.find(
                        (replica) => replica.name === each.name && replica.scope === each.scope,
                    );

                    return (
                        reflection?.position?.log === position.log &&
                        reflection.position.epoch === position.epoch &&
                        reflection.position.sequence >= position.sequence
                    );
                });

                return row.isRemoved ? included.length === 0 : included.length > 0 && isReached;
            })
        );
    }

    /** Match the executed mutations whose changes a position includes. */
    static #acknowledged(position: LogPosition): SQL | undefined {
        return and(
            eq(mutation.state, "executed"),
            eq(mutation.log, position.log),
            eq(mutation.epoch, position.epoch),
            lte(mutation.sequence, position.sequence),
        );
    }

    /** Count the rows meeting a condition. */
    static #countWhen(condition: SQL | undefined): SQL<number> {
        return count(sql`CASE WHEN ${condition} THEN 1 END`);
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
