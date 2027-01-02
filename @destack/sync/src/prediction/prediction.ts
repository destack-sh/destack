import { ReplicaSet } from "../replica/set.ts";
import { replicaPosition, type Reflection } from "../replica/table.ts";
import {
    and,
    asc,
    desc,
    eq,
    inArray,
    isNotNull,
    max,
    ne,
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
import { type JsonObject, JsonValue, present } from "@destack/schema";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { Call, type Mutation } from "../call/index.ts";
import { Subject } from "../call/subject.ts";
import type { Page } from "../query/page.ts";
import { mutation, checkout, MUTATION_STATES, type Refusal } from "./table.ts";

/** A layer's predicted row before and after, in encoded JSON form. */
interface ChangeRecord {
    /** The row's table, by SQL name. */
    readonly table: string;
    /** The digest of the table's layout, absent from a change an earlier engine stored. */
    readonly layout?: string;
    /** The encoded row before the layer, null for a row it creates. */
    readonly before: JsonObject | null;
    /** The encoded row after the layer, null for a row it removes. */
    readonly after: JsonObject | null;
}

/** Lifecycle event emitted by a prediction for its outbox. */
export type PredictionEvent =
    | { readonly kind: "added"; readonly id: string; readonly calls: readonly Call[] }
    | { readonly kind: "acknowledged"; readonly id: string }
    | { readonly kind: "settled"; readonly ids: readonly string[] }
    | { readonly kind: "evicted" };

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

/** Who queued a mutation. */
interface MutationSender {
    /** The party queueing it. */
    readonly origin: string;
    /** The installation acting for the party, null for the outbox's own. */
    readonly actor: Subject | null;
}

/** The rebase reasons every client meets by design. */
const ROUTINE_REBASES: ReadonlySet<RebaseReason> = new Set(["snapshot", "stage", "checkout"]);

/** Why a page fails to confirm predictions in place: it diverged, or they read its tables. */
export type ConfirmReason = "divergence" | "read";

/** How a page differs from the predicted rows: another row, none, one's existence or its values. */
type Difference = "unpredicted" | "absent" | "existence" | "values";

/** Reports whether a row, given in JSON form, has changes that its home has not executed. */
export type ChangeCheck = (table: Table, row: JsonObject) => boolean;

/** Why predictions rebase. */
export type RebaseReason =
    | ConfirmReason
    | "snapshot"
    | "stage"
    | "results"
    | "overlap"
    | "checkout"
    | "release"
    | "reflection"
    | "rejection"
    | "unfollow";

/** The outcome of confirming a server page against active prediction layers. */
export type Confirmation =
    | {
          /** The page confirmed in place without reverting or re-predicting. */
          readonly kind: "confirmed";
          /** The mutation identifiers dropped or narrowed in place. */
          readonly ids: readonly string[];
          /** Whether every change in the page matched the predicted rows byte-for-byte. */
          readonly isExact?: boolean;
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

/** Where a mutation ran at its home. */
export interface Execution extends LogPosition {
    /** The names of the tables the home wrote, absent where it did not say. */
    readonly tables?: readonly string[] | undefined;
}

/** What a client's replica shows over the server's rows: queued mutations and the branch. */
export class Prediction {
    /** Read the tables predictions change, which grow with the types a device declares. */
    readonly #tables: () => readonly Table[];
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
    readonly #executed = new Map<string, Execution>();
    /** Monotonic counter bumped whenever a new pending mutation may exist. */
    #queueVersion = 0;
    /** Last `#queueVersion` that `next()` read to empty, absent before the first read. */
    #readVersion: number | undefined;
    /** Signals `next()` when a new pending mutation may exist. */
    readonly #changed = new Notify();
    /** Notifies the outbox of prediction lifecycle transitions. */
    readonly #onEvent: ((event: PredictionEvent) => void) | undefined;
    /** The last database state whose applied table lists were cached in memory. */
    #tablesState: DatabaseConnection["state"] | undefined;
    /** The commit versions of `mutation` (and `checkout`) when `#activeTables` was loaded. */
    #tablesVersion: string | undefined;
    /** Cached table lists of applied predictions. */
    #activeTables: string[][] = [];

    /** Predict a queue over some tables. */
    constructor(definition: {
        /** Read the tables predictions change. */
        readonly tables: () => readonly Table[];
        /** Predict a mutation inside a transaction, optionally returning written row changes. */
        readonly predict: (
            transaction: DatabaseConnection,
            mutation: Mutation,
        ) => Promise<readonly RowChange[] | void>;
        /** Read the tables a call's prediction may read. */
        readonly reads: (call: Call) => readonly string[];
        /** The rows branches change, absent for a client without branches. */
        readonly branches?: BranchSource;
        /** Callback invoked on prediction lifecycle transitions. */
        readonly onEvent?: (event: PredictionEvent) => void;
    }) {
        // store the tables and how calls and branches predict
        this.#tables = definition.tables;
        this.#predict = definition.predict;
        this.#reads = definition.reads;
        this.#branches = definition.branches;
        this.#onEvent = definition.onEvent;
    }

    /** Notify listeners that settled mutations were dropped by a committed transaction. */
    notifySettled(ids: readonly string[]): void {
        if (ids.length > 0) {
            this.#onEvent?.({ kind: "settled", ids });
        }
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
            /** The installation acting for the party, absent for the outbox's own. */
            readonly actor?: Subject | undefined;
        } = {},
    ): Promise<{ readonly id: string; readonly result: Result }> {
        // predict it, then log it as a new mutation or composed into the latest
        const sender = { origin, actor: options.actor ?? null };
        const added = await database.transaction(
            async (transaction) => {
                // place the layer on top of the main line with no branch shown, reading only the top
                const checkedOut = await this.checkedOut(transaction);
                if (checkedOut === undefined) {
                    return await this.#addOnTop(transaction, id, sender, predict);
                }

                // place it on top, or after the main line's below a checked-out branch
                const branch = options.isMainLine === true ? undefined : checkedOut;
                const stack = await this.#stack(transaction, checkedOut);
                const index =
                    branch === undefined && checkedOut !== undefined
                        ? stack.findIndex((entry) => entry.kind === "branch")
                        : stack.length;

                // offer the top mutation to compose into while it is unsent, the sender's and on the line
                const latest =
                    index === stack.length
                        ? await this.#composable(transaction, stack.at(-1), sender, branch)
                        : undefined;

                // revert the branch and branch mutations above a main-line insert, then predict
                if (index < stack.length) {
                    await transaction.log.asReplica(() =>
                        this.#revertBranch(transaction, checkedOut),
                    );
                }
                const recorded = await this.#record(transaction, async (nested) => {
                    const predicted = await predict(nested, latest);

                    return {
                        calls: predicted.calls,
                        result: predicted,
                        ...(predicted.changes === undefined ? {} : { changes: predicted.changes }),
                    };
                });
                const { kind, result } = recorded.value;

                // compose it into the latest mutation, extending its diff
                if (kind === "compose") {
                    const composed = present(latest, "the mutation a prediction composes into");
                    await this.#compose(transaction, composed.id, recorded.calls, recorded.changes);

                    return { id: composed.id, calls: recorded.calls, result };
                }

                // queue it as a new mutation with its diff, then re-apply any reverted branch layers on top
                await this.#append(transaction, {
                    id,
                    ...sender,
                    calls: recorded.calls,
                    branch,
                    changes: await this.#encode(transaction, recorded.changes),
                    tables: this.#tableNames(recorded.calls, recorded.changes),
                });
                await this.#apply(transaction, stack.slice(index), recorded.after);

                return { id, calls: recorded.calls, result };
            },
            { constraints: "deferred" },
        );
        Prediction.#scope(database).log.info("destack.prediction.added", {
            "destack.mutation.id": added.id,
            "destack.prediction.kind": added.id === id ? "add" : "compose",
        });
        this.#queueVersion += 1;
        this.#changed.notify();
        if (added.id === id) {
            this.#onEvent?.({ kind: "added", id, calls: added.calls });
        }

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
        sender: MutationSender,
        predict: (
            transaction: DatabaseConnection,
            latest: Mutation | undefined,
        ) => Promise<Predicted<Result>>,
    ): Promise<{ readonly id: string; readonly calls: readonly Call[]; readonly result: Result }> {
        // read the highest-positioned mutation for both composition and next-position allocation
        const [top] = await transaction
            .select({
                id: mutation.id,
                position: mutation.position,
                calls: mutation.calls,
                branch: mutation.branch,
                origin: mutation.origin,
                actor: mutation.actor,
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
            Prediction.#isSender(top, sender) &&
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

            return { id: composed.id, calls: recorded.calls, result };
        }

        // queue it as a new mutation with its predicted diff in one insert
        await this.#append(transaction, {
            id,
            ...sender,
            calls: recorded.calls,
            branch: undefined,
            position: (top?.position ?? 0) + 1,
            changes: await this.#encode(transaction, recorded.changes),
            tables: this.#tableNames(recorded.calls, recorded.changes),
        });

        return { id, calls: recorded.calls, result };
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
                            await transaction
                                .insert(checkout)
                                .values({ id: 1, branch, changes: null, tables: null });
                        }
                    },
                    { reason: "checkout" },
                );
            },
            { constraints: "deferred" },
        );
    }

    /** List the tables each applied prediction reads or writes, empty without predictions. */
    async layers(database: DatabaseConnection): Promise<string[][]> {
        // reuse the table lists while mutation (and checkout) versions are unchanged
        const watched =
            this.#branches === undefined
                ? [mutation[TABLE].sqlName]
                : [mutation[TABLE].sqlName, checkout[TABLE].sqlName];
        const version = database.cacheVersions(watched)?.join(":");
        if (
            version !== undefined &&
            this.#tablesState === database.state &&
            this.#tablesVersion === version
        ) {
            return this.#activeTables;
        }

        // read applied table lists in apply order without scanning change layouts
        const tablesByName = this.#tablesByName();
        const active = (await this.#readActive(database)).filter((entry) =>
            this.#hasTables(entry, tablesByName),
        );
        const tables = active.map((entry) => Prediction.#parseTables(entry.tables));
        const after =
            version !== undefined ? database.cacheVersions(watched)?.join(":") : undefined;
        if (version !== undefined && after === version) {
            this.#tablesState = database.state;
            this.#tablesVersion = version;
            this.#activeTables = tables;
        }

        return tables;
    }

    /** Read each applied prediction's rows before and after, in the order applied. */
    async predicted(database: DatabaseConnection): Promise<RowChange[]> {
        const tables = this.#tablesByName();
        const active = await this.#active(database, tables);

        return active.flatMap((entry) => this.#decode(entry.changes, tables));
    }

    /** Read all currently applied prediction diffs in apply order, without layout filtering. */
    async #readActive(database: DatabaseConnection): Promise<
        {
            readonly kind: "mutation" | "branch";
            readonly key: string;
            readonly changes: string;
            readonly tables: string;
        }[]
    > {
        // read applied mutations and the checked-out branch diff, then order them
        const rows = await database
            .select({
                id: mutation.id,
                branch: mutation.branch,
                changes: mutation.changes,
                tables: mutation.tables,
            })
            .from(mutation)
            .where(isNotNull(mutation.changes))
            .orderBy(asc(mutation.position));
        const branchRow = await this.#readBranch(database);

        return Prediction.#orderActive(rows, branchRow);
    }

    /** Read all currently applied prediction diffs in apply order: main line, checkout, branch. */
    async #active(
        database: DatabaseConnection,
        tables: ReadonlyMap<string, Table> = this.#tablesByName(),
    ): Promise<
        {
            readonly kind: "mutation" | "branch";
            readonly key: string;
            readonly changes: string;
            readonly tables: string;
        }[]
    > {
        // leave out the changes of tables with another layout since
        const active = (await this.#readActive(database)).filter((entry) =>
            this.#hasTables(entry, tables),
        );

        return await Promise.all(
            active.map(async (entry) => ({
                ...entry,
                changes: await this.#withoutOldLayouts(database, entry.changes, tables),
            })),
        );
    }

    /** Read the checked-out branch's applied diff, absent on clients without branches. */
    async #readBranch(database: DatabaseConnection): Promise<
        | {
              readonly branch: string;
              readonly changes: string | null;
              readonly tables: string | null;
          }
        | undefined
    > {
        if (this.#branches === undefined) {
            return undefined;
        }
        const [row] = await database
            .select({
                branch: checkout.branch,
                changes: checkout.changes,
                tables: checkout.tables,
            })
            .from(checkout)
            .where(isNotNull(checkout.changes));

        return row;
    }

    /** Order applied diffs: main-line mutations, checked-out branch, then branch mutations. */
    static #orderActive(
        rows: readonly {
            readonly id: string;
            readonly branch: string | null;
            readonly changes: string | null;
            readonly tables: string | null;
        }[],
        branchRow:
            | {
                  readonly branch: string;
                  readonly changes: string | null;
                  readonly tables: string | null;
              }
            | undefined,
    ): {
        readonly kind: "mutation" | "branch";
        readonly key: string;
        readonly changes: string;
        readonly tables: string;
    }[] {
        // take main-line applied diffs first
        const active: {
            readonly kind: "mutation" | "branch";
            readonly key: string;
            readonly changes: string;
            readonly tables: string;
        }[] = [];
        for (const row of rows) {
            if (row.branch === null && row.changes !== null && row.tables !== null) {
                active.push({
                    kind: "mutation",
                    key: row.id,
                    changes: row.changes,
                    tables: row.tables,
                });
            }
        }
        if (branchRow === undefined || branchRow.changes === null || branchRow.tables === null) {
            return active;
        }

        // append the checked-out branch diff followed by its branch mutations
        active.push({
            kind: "branch",
            key: branchRow.branch,
            changes: branchRow.changes,
            tables: branchRow.tables,
        });
        for (const row of rows) {
            if (row.branch === branchRow.branch && row.changes !== null && row.tables !== null) {
                active.push({
                    kind: "mutation",
                    key: row.id,
                    changes: row.changes,
                    tables: row.tables,
                });
            }
        }

        return active;
    }

    /** Confirm a replica's page in place when it repeats bottom predictions, else ask to rebase. */
    async confirm(
        transaction: DatabaseConnection,
        page: Page,
        replica: Pick<Reflection, "name" | "scope">,
        tables: readonly Table[],
        home: LogPosition,
    ): Promise<Confirmation> {
        // read the queued and applied mutations in one query
        const listedIds = page.mutations ?? [];
        const listed = new Set(listedIds);
        const mutationRows = await transaction
            .select({
                id: mutation.id,
                origin: mutation.origin,
                state: mutation.state,
                branch: mutation.branch,
                changes: mutation.changes,
                tables: mutation.tables,
            })
            .from(mutation)
            .orderBy(asc(mutation.position));
        const origins = new Map<string, string[]>();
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

        // order active applied predictions: main-line mutations, then checked-out branch, then branch mutations
        const active = Prediction.#orderActive(mutationRows, await this.#readBranch(transaction));
        if (active.length === 0) {
            return { kind: "confirmed", ids: [], origins };
        }

        // index incoming server changes by encoded primary key, decoding only tables with predefined rows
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
            if (
                table[TABLE].predefined.length > 0 &&
                Key.isPredefined(table, Key.decode(table, change.row))
            ) {
                continue;
            }
            const key = Prediction.#encodedKey(change.table, table, change.row);
            if (key === undefined) {
                continue;
            }
            touchedTables.add(change.table);
            incoming.set(key, {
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
                Prediction.#parseTables(entry.tables).some((name) => tableByName.has(name));
            if (!isListed && !isExecutedAt) {
                break;
            }
            prefixLength += 1;
        }

        // without a confirmed prefix, confirm as a no-op when no active layer touches the page's tables
        if (prefixLength === 0) {
            const hasOverlap = active.some((entry) =>
                Prediction.#parseTables(entry.tables).some((name) => touchedTables.has(name)),
            );
            if (!hasOverlap && !(await this.includes(transaction, home))) {
                return { kind: "confirmed", ids: [], origins };
            }

            return { kind: "rebase", reason: "read", origins };
        }

        // net the prefix's predicted local changes in encoded JSON form, tracking cross-replica rows
        const prefix = active.slice(0, prefixLength);
        const expected = new Map<string, ChangeRecord>();
        const remainingByLayer = new Map<string, ChangeRecord[]>();
        for (const entry of prefix) {
            const changes = Prediction.#parseChanges(entry.changes);
            const elsewhere: ChangeRecord[] = [];
            for (const change of changes) {
                const table = tableByName.get(change.table);
                if (table !== undefined) {
                    const row = change.after ?? change.before;
                    if (row !== null) {
                        const key = Prediction.#encodedKey(change.table, table, row);
                        if (key !== undefined) {
                            const prior = expected.get(key);
                            if (
                                prior !== undefined &&
                                prior.before === null &&
                                change.after === null
                            ) {
                                expected.delete(key);
                            } else {
                                expected.set(
                                    key,
                                    prior === undefined
                                        ? change
                                        : { ...change, before: prior.before },
                                );
                            }
                        }
                    }
                } else {
                    elsewhere.push(change);
                }
            }
            remainingByLayer.set(entry.key, elsewhere);
        }

        // report a page that leaves out a predicted row, or one a higher layer read
        const diverged = (table: string, difference: Difference): Confirmation => {
            Prediction.#scope(transaction).log.info("destack.prediction.diverged", {
                "db.collection.name": table,
                "destack.prediction.difference": difference,
            });

            return { kind: "rebase", reason: "divergence", origins };
        };

        // find a row the home alone wrote, such as an object's history
        const unpredicted = [...incoming].find(([key]) => !expected.has(key));
        let changed: { readonly table: string; readonly difference: Difference } | undefined =
            unpredicted && {
                table: unpredicted[1].table[TABLE].sqlName,
                difference: "unpredicted",
            };

        // compare each predicted row with the arrived one
        for (const [key, change] of expected) {
            const arrived = incoming.get(key);
            if (arrived === undefined) {
                return diverged(change.table, "absent");
            } else if ((change.after === null) !== (arrived.operation === "delete")) {
                return diverged(change.table, "existence");
            } else if (change.after !== null && !JsonValue.equals(change.after, arrived.encoded)) {
                changed ??= { table: change.table, difference: "values" };
            }
        }

        // refuse higher layers over confirmed keys
        if (active.length > prefixLength) {
            const incomingKeys = new Set(incoming.keys());
            for (const entry of active.slice(prefixLength)) {
                const entryTables = Prediction.#parseTables(entry.tables);
                if (!entryTables.some((name) => touchedTables.has(name))) {
                    continue;
                }
                if (changed !== undefined) {
                    return diverged(changed.table, changed.difference);
                }
                if (Prediction.#touchesIncoming(entry.changes, tableByName, incomingKeys)) {
                    return { kind: "rebase", reason: "read", origins };
                }
            }
        }

        // read every replica's reflection once
        const reflections = await new ReplicaSet(transaction).reflections();

        // rebase when any confirmed layer wrote a table no other replica follows
        const hasElsewhere = prefix.some(
            (entry) => (remainingByLayer.get(entry.key)?.length ?? 0) > 0,
        );
        if (hasElsewhere) {
            const replicated = new Set(reflections.flatMap((reflection) => reflection.tables));
            for (const entry of prefix) {
                const elsewhere = remainingByLayer.get(entry.key) ?? [];
                if (elsewhere.some((change) => !replicated.has(change.table))) {
                    return { kind: "rebase", reason: "read", origins };
                }
            }
        }

        // read the other replicas
        const others = reflections.filter(
            (reflection) => reflection.name !== replica.name || reflection.scope !== replica.scope,
        );

        // narrow each mutation to the changes other replicas still lack
        const dropped: string[] = [];
        for (const entry of prefix) {
            // place the mutation where it ran, else at the page
            const position = this.#executed.get(entry.key) ?? home;
            const written = Prediction.#parseTables(entry.tables);
            const { late } = Prediction.#replicas(position, written, others);
            const lagging = new Set(late.flatMap((reflection) => reflection.tables));
            const kept = Prediction.#parseChanges(entry.changes).filter(
                (change) => !tableByName.has(change.table) || lagging.has(change.table),
            );

            // drop a fully confirmed mutation
            if (kept.length === 0) {
                dropped.push(entry.key);
            }
            // keep the rest of a mutation for its lagging tables
            else {
                const keptTables = [...new Set(kept.map((change) => change.table))].toSorted();
                await transaction
                    .update(mutation)
                    .set({ changes: JSON.stringify(kept), tables: JSON.stringify(keptTables) })
                    .where(eq(mutation.id, entry.key));
            }
        }
        if (dropped.length > 0) {
            for (const id of dropped) {
                this.#sent.delete(id);
                this.#executed.delete(id);
            }
            await transaction.delete(mutation).where(inArray(mutation.id, dropped));
            Prediction.#scope(transaction).log.info("destack.prediction.confirmed", {
                "destack.mutation.ids": dropped,
            });
        }

        return { kind: "confirmed", ids: dropped, isExact: changed === undefined, origins };
    }

    /** Parse encoded changes written by this prediction without full schema decoding. */
    static #parseChanges(encoded: string): ChangeRecord[] {
        // verify the top-level array of change entries
        const parsed: unknown = JSON.parse(encoded);
        if (!Array.isArray(parsed)) {
            throw new TypeError("prediction changes must be an array");
        }
        const changes: ChangeRecord[] = [];
        for (const item of parsed) {
            if (typeof item !== "object" || item === null) {
                throw new TypeError("stored prediction change must be an object");
            }
            const table: unknown = Reflect.get(item, "table");
            const layout: unknown = Reflect.get(item, "layout");
            const before: unknown = Reflect.get(item, "before");
            const after: unknown = Reflect.get(item, "after");
            if (typeof table !== "string") {
                throw new TypeError("stored prediction change table must be a string");
            }
            changes.push({
                table,
                ...(typeof layout === "string" ? { layout } : {}),
                before: isRecord(before) ? before : null,
                after: isRecord(after) ? after : null,
            });
        }

        return changes;
    }

    /** Parse stored SQL table names written by this prediction without schema validation. */
    static #parseTables(encoded: string): string[] {
        // verify the array of table names
        const parsed: unknown = JSON.parse(encoded);
        if (!Array.isArray(parsed)) {
            throw new TypeError("stored prediction tables must be an array");
        }
        const names: string[] = [];
        for (const item of parsed) {
            if (typeof item !== "string") {
                throw new TypeError("stored prediction table name must be a string");
            }
            names.push(item);
        }

        return names;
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
        // scan encoded changes using primary key columns without decoding rows
        for (const change of Prediction.#parseChanges(encoded)) {
            const table = tableByName.get(change.table);
            const row = change.after ?? change.before;
            if (table === undefined || row === null) {
                continue;
            }
            const key = Prediction.#encodedKey(change.table, table, row);
            if (key !== undefined && incomingKeys.has(key)) {
                return true;
            }
        }

        return false;
    }

    /** Report whether some changes write a row, given in JSON form. */
    static #changes(changes: readonly RowChange[], table: Table, row: JsonObject): boolean {
        const { key, sqlName } = table[TABLE];

        return changes.some((change) => {
            const image = change.after ?? change.before;
            const encoded = image === null ? undefined : change.table[TABLE].encode(image);

            return (
                change.table[TABLE].sqlName === sqlName &&
                key.every((name) => JsonValue.equals(encoded?.[name] ?? null, row[name] ?? null))
            );
        });
    }

    /** Revert active layers, apply server or queue updates, drop reflected ones and re-predict. */
    async rebase<Result>(
        transaction: DatabaseConnection,
        apply: (isChanged: ChangeCheck) => Promise<Result>,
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
        readonly dropped: readonly string[];
    }> {
        return Prediction.#scope(transaction).span(
            "destack.prediction.rebase",
            { "destack.prediction.reason": options.reason },
            async () => {
                // locate any page mutations and snapshot current applied diffs before reverting
                const origins =
                    options.mutations !== undefined && options.home !== undefined
                        ? await this.#locate(transaction, options.mutations, options.home)
                        : new Map<string, readonly string[]>();
                const tables = this.#tablesByName();
                const active = await this.#active(transaction, tables);
                const priorChanges = new Map(
                    active.map((row) => [row.key, this.#decode(row.changes, tables)] as const),
                );

                // log each rebase, routine ones at debug
                if (priorChanges.size > 0) {
                    const level = ROUTINE_REBASES.has(options.reason) ? "debug" : "info";
                    Prediction.#scope(transaction).log[level]("destack.prediction.rebased", {
                        "destack.mutation.ids": [...priorChanges.keys()],
                        "destack.prediction.reason": options.reason,
                    });
                }

                // revert every active diff, then run the caller's update and drop unfollowed mutations
                await transaction.log.asReplica(() =>
                    this.#revertAll(transaction, active, priorChanges),
                );
                const result = await apply((table, row) =>
                    [...priorChanges].some(
                        ([id, changes]) =>
                            !this.#executed.has(id) && Prediction.#changes(changes, table, row),
                    ),
                );
                const dropped: string[] = [];
                if (options.drop !== undefined && options.drop.length > 0) {
                    for (const id of options.drop) {
                        this.#sent.delete(id);
                        dropped.push(id);
                    }
                    await transaction
                        .delete(mutation)
                        .where(inArray(mutation.id, [...options.drop]));
                    Prediction.#scope(transaction).log.info("destack.prediction.settled", {
                        "destack.mutation.ids": [...options.drop],
                    });
                }

                // drop executed mutations whose written tables are reflected, keeping unreflected cross-replica changes
                const reflections = await new ReplicaSet(transaction).reflections();
                const { carried, dropped: reflected } = await this.#drop(
                    transaction,
                    reflections,
                    priorChanges,
                );
                dropped.push(...reflected);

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
                    undefined,
                    carried,
                );

                return { result, origins, dropped };
            },
            { duration: false },
        );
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

    /** Predict layers in order, continuing each one's changes from the last. */
    async #apply(
        transaction: DatabaseConnection,
        layers: readonly Layer[],
        after: LogId | undefined,
        carried?: ReadonlyMap<string, readonly RowChange[]>,
    ): Promise<void> {
        let cursor = after;
        for (const entry of layers) {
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
                await transaction
                    .update(mutation)
                    .set({
                        changes: await this.#encode(transaction, recorded.changes),
                        tables: JSON.stringify(tables),
                    })
                    .where(eq(mutation.id, entry.mutation.id));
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

            // store its changes and tables on its mutation or checkout row
            const encodedChanges = await this.#encode(transaction, recorded.changes);
            const encodedTables = this.#tableNames(
                recorded.calls,
                recorded.changes,
                entry.kind === "branch",
            );
            if (entry.kind === "mutation") {
                await transaction
                    .update(mutation)
                    .set({ changes: encodedChanges, tables: encodedTables })
                    .where(eq(mutation.id, entry.mutation.id));
            } else {
                await transaction
                    .update(checkout)
                    .set({ changes: encodedChanges, tables: encodedTables })
                    .where(eq(checkout.branch, entry.branch));
            }
        }
    }

    /** Report whether a mutation comes from a party and the installation acting for it. */
    static #isSender(queued: MutationSender, { origin, actor }: MutationSender): boolean {
        return (
            queued.origin === origin && Subject.same(queued.actor ?? undefined, actor ?? undefined)
        );
    }

    /** Read the top layer's mutation when a prediction may compose into it, else absent. */
    async #composable(
        transaction: DatabaseConnection,
        top: Layer | undefined,
        sender: MutationSender,
        branch: string | undefined,
    ): Promise<Mutation | undefined> {
        // take only a mutation layer
        if (top?.kind !== "mutation") {
            return undefined;
        }

        // take it while queued, the sender's and on the same line
        const [row] = await transaction
            .select({
                origin: mutation.origin,
                actor: mutation.actor,
                state: mutation.state,
                branch: mutation.branch,
            })
            .from(mutation)
            .where(eq(mutation.id, top.mutation.id));
        const isComposable =
            row !== undefined &&
            row.state === "queued" &&
            !this.#sent.has(top.mutation.id) &&
            !this.#executed.has(top.mutation.id) &&
            Prediction.#isSender(row, sender) &&
            row.branch === (branch ?? null);

        return isComposable ? top.mutation : undefined;
    }

    /** Replace a queued mutation's calls with composed ones, and extend its predicted diff. */
    async #compose(
        transaction: DatabaseConnection,
        id: string,
        calls: readonly Call[],
        changes: readonly RowChange[],
    ): Promise<void> {
        // read the earlier diff, compose in the new changes, and update the mutation in one write
        const [row] = await transaction
            .select({ changes: mutation.changes })
            .from(mutation)
            .where(eq(mutation.id, id));
        const stored = present(row?.changes, "a queued mutation's diff");
        const earlier = this.#decode(await this.#withoutOldLayouts(transaction, stored));
        const composed = Prediction.#composed([...earlier, ...changes]);
        await transaction
            .update(mutation)
            .set({
                calls: [...calls],
                changes: await this.#encode(transaction, composed),
                tables: this.#tableNames(calls, composed),
            })
            .where(eq(mutation.id, id));
    }

    /** Write a layer's changes as JSON text. */
    async #encode(database: DatabaseConnection, changes: readonly RowChange[]): Promise<string> {
        const records = changes.map(async ({ table, before, after }): Promise<ChangeRecord> => ({
            table: table[TABLE].sqlName,
            layout: await database.log.layout(table),
            before: before === null ? null : table[TABLE].encode(before),
            after: after === null ? null : table[TABLE].encode(after),
        }));

        return JSON.stringify(await Promise.all(records));
    }

    /** Leave out the changes of tables with another layout since, whose rows load again. */
    async #withoutOldLayouts(
        database: DatabaseConnection,
        encoded: string,
        tables: ReadonlyMap<string, Table> = this.#tablesByName(),
    ): Promise<string> {
        // compare the layout of each change with the table
        const changes = Prediction.#parseChanges(encoded);
        const layouts = await Promise.all(
            changes.map(async (change) => {
                const table = tables.get(change.table);

                return table === undefined ? change.layout : await database.log.layout(table);
            }),
        );
        const current = changes.filter(
            ({ layout }, index) => layout === undefined || layout === layouts[index],
        );

        return current.length === changes.length ? encoded : JSON.stringify(current);
    }

    /** Read a layer's changes from JSON text. */
    #decode(
        changes: string,
        tables: ReadonlyMap<string, Table> = this.#tablesByName(),
    ): RowChange[] {
        return Prediction.#parseChanges(changes).map((change) => {
            const table = tables.get(change.table);
            if (table === undefined) {
                throw new TypeError(`a prediction changed an unknown table: '${change.table}'`);
            }

            return {
                table,
                before: change.before === null ? null : Table.decode(table, change.before),
                after: change.after === null ? null : Table.decode(table, change.after),
            };
        });
    }

    /** Report whether the store has every table a layer's changes write. */
    #hasTables(
        { changes }: { readonly changes: string | null },
        tables: ReadonlyMap<string, Table> = this.#tablesByName(),
    ): boolean {
        return (
            changes === null ||
            Prediction.#parseChanges(changes).every((change) => tables.has(change.table))
        );
    }

    /** Map the tables predictions change by their SQL names. */
    #tablesByName(): ReadonlyMap<string, Table> {
        return new Map(this.#tables().map((table) => [table[TABLE].sqlName, table]));
    }

    /** Revert all applied prediction diffs in reverse order and clear their stored diffs. */
    async #revertAll(
        transaction: DatabaseConnection,
        active: readonly {
            readonly kind: "mutation" | "branch";
            readonly key: string;
            readonly changes: string;
        }[],
        decoded: ReadonlyMap<string, readonly RowChange[]>,
    ): Promise<void> {
        if (active.length === 0) {
            return;
        }

        // restore each row as it was before the first diff, latest change first
        const inverse = new ChangeSet();
        for (const row of active.toReversed()) {
            const changes = present(decoded.get(row.key), "the changes of an applied layer");
            for (const { table, before, after } of changes.toReversed()) {
                inverse.write({ table, before: after, after: before });
            }
        }

        // write the restored rows and clear applied diffs on mutation and checkout
        await inverse.apply(transaction);
        const reverted = active.flatMap((row) => (row.kind === "mutation" ? [row.key] : []));
        await transaction
            .update(mutation)
            .set({ changes: null, tables: null })
            .where(inArray(mutation.id, reverted));
        if (this.#branches !== undefined && active.some((row) => row.kind === "branch")) {
            await transaction
                .update(checkout)
                .set({ changes: null, tables: null })
                .where(isNotNull(checkout.changes));
        }
    }

    /** Revert the checked-out branch and its mutations above a main-line insert. */
    async #revertBranch(transaction: DatabaseConnection, branch: string): Promise<void> {
        // read the branch and branch-mutation diffs in reverse apply order
        const branchMutations = await transaction
            .select({ changes: mutation.changes })
            .from(mutation)
            .where(and(eq(mutation.branch, branch), isNotNull(mutation.changes)))
            .orderBy(desc(mutation.position));
        const [branchRow] = await transaction
            .select({ changes: checkout.changes })
            .from(checkout)
            .where(and(eq(checkout.branch, branch), isNotNull(checkout.changes)));
        const diffs = [
            ...branchMutations.flatMap((row) => (row.changes === null ? [] : [row.changes])),
            ...(branchRow?.changes === null || branchRow?.changes === undefined
                ? []
                : [branchRow.changes]),
        ];
        if (diffs.length === 0) {
            return;
        }

        // restore each row, latest change first, then clear the reverted diffs
        const inverse = new ChangeSet();
        for (const encoded of diffs) {
            const changes = this.#decode(await this.#withoutOldLayouts(transaction, encoded));
            for (const { table, before, after } of changes.toReversed()) {
                inverse.write({ table, before: after, after: before });
            }
        }
        await inverse.apply(transaction);
        if (branchMutations.length > 0) {
            await transaction
                .update(mutation)
                .set({ changes: null, tables: null })
                .where(and(eq(mutation.branch, branch), isNotNull(mutation.changes)));
        }
        if (branchRow !== undefined) {
            await transaction
                .update(checkout)
                .set({ changes: null, tables: null })
                .where(eq(checkout.branch, branch));
        }
    }

    /** List a mutation's read set: the tables its calls read or write, by SQL name. */
    #readSet(calls: readonly Call[]): string[] {
        return [...new Set(calls.flatMap((call) => this.#reads(call)))].toSorted();
    }

    /** List the tables a layer reads or writes, with the branch rows' table for a branch. */
    #tableNames(calls: readonly Call[], changes: readonly RowChange[], isBranch = false): string {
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
        const tablesByName = this.#tablesByName();
        const tables = [...tablesByName.values()];
        const loggedTables = tables.filter(
            (table) => !transaction.state.unlogged.has(table[TABLE].sqlName),
        );
        const before =
            after ?? (loggedTables.length === 0 ? undefined : await transaction.log.lastId());
        const { calls, result, changes } = await predict(transaction);

        // reuse supplied changes without advancing the log cursor, so later untracked layers reread it
        if (changes !== undefined) {
            return {
                calls,
                value: result,
                changes: Prediction.#composed(
                    changes.filter((change) => tablesByName.has(change.table[TABLE].sqlName)),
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
        entry: MutationSender & {
            /** The request identifier. */
            readonly id: string;
            /** The calls. */
            readonly calls: readonly Call[];
            /** The branch the calls are pushed to, absent on the main line. */
            readonly branch: string | undefined;
            /** A precomputed position when the caller already read the top mutation. */
            readonly position?: number;
            /** The predicted diff while applied, as JSON text. */
            readonly changes?: string;
            /** The predicted tables while applied, as a JSON array of SQL names. */
            readonly tables?: string;
        },
    ): Promise<void> {
        const position =
            entry.position ??
            ((await transaction.select({ position: max(mutation.position) }).from(mutation))[0]
                ?.position ?? 0) + 1;
        await transaction.insert(mutation).values({
            id: entry.id,
            origin: entry.origin,
            actor: entry.actor,
            position,
            calls: [...entry.calls],
            branch: entry.branch ?? null,
            error: null,
            changes: entry.changes ?? null,
            tables: entry.tables ?? null,
        });
    }

    /** Read the mutations of known tables the server has not rejected, in order. */
    async #queued(
        database: DatabaseConnection,
    ): Promise<{ readonly id: string; readonly calls: Call[]; readonly branch: string | null }[]> {
        const rows = await database
            .select({
                id: mutation.id,
                calls: mutation.calls,
                branch: mutation.branch,
                changes: mutation.changes,
            })
            .from(mutation)
            .where(ne(mutation.state, "rejected"))
            .orderBy(asc(mutation.position));

        const tables = this.#tablesByName();

        return rows.filter((row) => this.#hasTables(row, tables));
    }

    /** Read the mutations waiting for the server, in order, with the branch each pushes to. */
    async pending(
        database: DatabaseConnection,
        options: {
            /** The most mutations to read, every pending one when absent. */
            readonly limit?: number;
        } = {},
    ): Promise<
        (Mutation & {
            readonly origin: string;
            readonly actor?: Subject;
            readonly branch?: string;
        })[]
    > {
        const { pending } = await this.#readPending(database);
        const rows = pending.map(({ tables: _tables, ...entry }) => entry);

        return options.limit === undefined ? rows : rows.slice(0, options.limit);
    }

    /** Read the pending mutation creating each row, by the row's identifier. */
    async creations(
        database: DatabaseConnection,
    ): Promise<ReadonlyMap<string, { readonly id: string; readonly calls: readonly Call[] }>> {
        // read the predicted changes of the pending mutations
        await this.#evictLost(database);
        const pending = await database
            .select({ id: mutation.id, calls: mutation.calls, changes: mutation.changes })
            .from(mutation)
            .where(and(eq(mutation.state, "queued"), isNotNull(mutation.changes)))
            .orderBy(asc(mutation.position));

        // list the rows each one adds
        const created = new Map<string, { readonly id: string; readonly calls: readonly Call[] }>();
        for (const { id, calls, changes } of pending) {
            for (const { before, after } of Prediction.#parseChanges(changes ?? "[]")) {
                const row = after?.["id"];
                if (before === null && typeof row === "string") {
                    created.set(row, { id, calls });
                }
            }
        }

        return created;
    }

    /** Read the queued mutations by status. */
    async #readPending(database: DatabaseConnection): Promise<{
        readonly queued: number;
        readonly pending: (Mutation & {
            readonly origin: string;
            readonly actor?: Subject;
            readonly branch?: string;
            readonly tables?: readonly string[];
        })[];
    }> {
        // evict any in-memory acknowledgements whose log moved to a new epoch
        await this.#evictLost(database);
        const rows = await database
            .select({
                id: mutation.id,
                origin: mutation.origin,
                actor: mutation.actor,
                calls: mutation.calls,
                branch: mutation.branch,
                tables: mutation.tables,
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
                ...(row.actor === null ? {} : { actor: row.actor }),
                ...(row.branch === null ? {} : { branch: row.branch }),
                ...(row.tables === null ? {} : { tables: Prediction.#parseTables(row.tables) }),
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
    ): Promise<
        (Mutation & {
            readonly origin: string;
            readonly actor?: Subject;
            readonly branch?: string;
            readonly tables?: readonly string[];
        })[]
    > {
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
            .select({
                id: mutation.id,
                calls: mutation.calls,
                actor: mutation.actor,
                error: mutation.error,
            })
            .from(mutation)
            .where(eq(mutation.state, "rejected"))
            .orderBy(mutation.position);

        return rows.map((row) => ({
            id: row.id,
            calls: row.calls,
            ...(row.actor === null ? {} : { actor: row.actor }),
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
            /** Whether to send a mutation now, else once woken, every one when absent. */
            readonly isReady?: (pending: Mutation) => boolean;
        } = {},
    ): Promise<
        (Mutation & {
            readonly origin: string;
            readonly actor?: Subject;
            readonly branch?: string;
            readonly tables?: readonly string[];
        })[]
    > {
        // read pending mutations only when new ones may have been queued or lost
        const replicaName = replicaPosition[TABLE].sqlName;
        for (;;) {
            if (this.#readVersion !== this.#queueVersion) {
                const version = this.#queueVersion;
                const read = await this.#readPending(database);
                const pending = read.pending.filter((row) => options.isReady?.(row) ?? true);
                if (pending.length > 0) {
                    const limited =
                        options.limit === undefined ? pending : pending.slice(0, options.limit);
                    for (const row of limited) {
                        this.#sent.add(row.id);
                    }

                    return limited;
                }
                this.#readVersion = version;
                continue;
            }

            // sleep until a new mutation is queued or an epoch change evicts an executed one
            const changed = this.#changed.signal;
            if (this.#executed.size === 0) {
                await waitSignal(changed, signal);
                continue;
            }
            const { generation } = database.state.commits;
            await database.log
                .waitUntil(
                    async (written) =>
                        this.#readVersion !== this.#queueVersion ||
                        (this.#executed.size > 0 && written.has(replicaName)),
                    AbortSignal.any([signal, changed]),
                    { generation, tables: [replicaPosition] },
                )
                .catch((error: unknown) => {
                    if (!changed.aborted || signal.aborted) {
                        throw error;
                    }
                });
            if (this.#executed.size > 0 && this.#readVersion === this.#queueVersion) {
                this.#readVersion = undefined;
            }
        }
    }

    /** Read the pending mutations again, as those passed over may be ready now. */
    wake(): void {
        this.#queueVersion += 1;
        this.#changed.notify();
    }

    /** Release claimed mutations that were not pushed so later edits may compose into them. */
    release(ids: readonly string[]): void {
        for (const id of ids) {
            this.#sent.delete(id);
        }
    }

    /** Record an executed mutation's home position, answering whether it is already reflected. */
    async acknowledge(
        database: DatabaseConnection,
        id: string,
        execution: Execution,
        predictedTables?: readonly string[],
    ): Promise<boolean> {
        // record the position in memory for a replica's later page to settle without a write transaction
        const wasSent = this.#sent.delete(id);
        this.#executed.set(id, execution);
        this.#onEvent?.({ kind: "acknowledged", id });

        // reuse the home's or the pushed tables while in flight, else check whether a page dropped it
        const knownTables = execution.tables ?? predictedTables;
        let tables: readonly string[];
        if (knownTables !== undefined && knownTables.length > 0 && wasSent) {
            tables = knownTables;
        } else {
            const [acknowledged] = await database
                .select({ calls: mutation.calls, tables: mutation.tables })
                .from(mutation)
                .where(eq(mutation.id, id));
            if (acknowledged === undefined) {
                this.#executed.delete(id);

                return true;
            }
            const written =
                acknowledged.tables === null ? [] : Prediction.#parseTables(acknowledged.tables);
            tables = written.length > 0 ? written : this.#readSet(acknowledged.calls);
        }
        const reflections = await new ReplicaSet(database).reflections();
        // skip a mutation a page already confirmed
        if (!this.#executed.has(id)) {
            return true;
        }
        const { replicas, late } = Prediction.#replicas(execution, tables, reflections);
        const isReflected = replicas.length > 0 && late.length === 0;
        Prediction.#scope(database).log.info("destack.prediction.acknowledged", {
            "destack.mutation.id": id,
            "destack.prediction.tables": tables,
            "destack.prediction.late": late.map(
                ({ name, scope, position: at }) =>
                    `${name} ${scope} ${at === undefined ? "unplaced" : `${at.log}:${at.epoch}:${String(at.sequence)}`}`,
            ),
            ...Prediction.#position(execution),
        });
        if (isReflected) {
            if (database.driver.transaction !== undefined) {
                await this.rebase(database, async () => {}, { reason: "reflection" });
            } else {
                await database.transaction(
                    (transaction) =>
                        this.rebase(transaction, async () => {}, { reason: "reflection" }),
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

    /** Drop reflected executed mutations, answering unreflected changes and dropped ids. */
    async #drop(
        transaction: DatabaseConnection,
        reflections: readonly Reflection[],
        priorChanges: ReadonlyMap<string, readonly RowChange[]>,
    ): Promise<{
        readonly carried: Map<string, RowChange[]>;
        readonly dropped: readonly string[];
    }> {
        // skip querying when no mutations have been acknowledged in memory
        const carried = new Map<string, RowChange[]>();
        if (this.#executed.size === 0) {
            return { carried, dropped: [] };
        }
        const executed = await transaction
            .select({
                id: mutation.id,
                calls: mutation.calls,
            })
            .from(mutation)
            .where(inArray(mutation.id, [...this.#executed.keys()]));
        if (executed.length === 0) {
            return { carried, dropped: [] };
        }

        // drop mutations whose written tables are all reflected; carry only unreflected tables' changes
        const tables = this.#tablesByName();
        const reflected: { readonly id: string; readonly tables: readonly string[] }[] = [];
        for (const row of executed) {
            const execution = present(this.#executed.get(row.id), "a mutation's execution");
            const prior = priorChanges.get(row.id);
            const writtenTables =
                execution.tables ??
                (prior !== undefined && prior.length > 0
                    ? [...new Set(prior.map((change) => change.table[TABLE].sqlName))]
                    : this.#readSet(row.calls));
            const { replicas, late } = Prediction.#replicas(execution, writtenTables, reflections);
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
                const isCurrent = remaining.every(
                    ({ table }) => tables.get(table[TABLE].sqlName) === table,
                );
                if (remaining.length === 0) {
                    reflected.push({ id: row.id, tables: writtenTables });
                }
                // leave changes of replaced tables to a new prediction
                else if (isCurrent) {
                    carried.set(row.id, remaining);
                }
            }
        }
        const dropped = reflected.map((row) => row.id);
        if (dropped.length > 0) {
            for (const id of dropped) {
                this.#sent.delete(id);
                this.#executed.delete(id);
            }
            await transaction.delete(mutation).where(inArray(mutation.id, dropped));
            Prediction.#scope(transaction).log.info("destack.prediction.dropped", {
                "destack.mutation.ids": dropped,
                "destack.prediction.tables": [...new Set(reflected.flatMap((row) => row.tables))],
            });
        }

        return { carried, dropped };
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
        // evict lost acknowledgements so they push again
        let isEvicted = false;
        const reflections = await new ReplicaSet(database).reflections();
        for (const [id, position] of this.#executed) {
            const isLogReflected = reflections.some(
                (reflection) => reflection.position?.log === position.log,
            );
            const isEpochReflected = reflections.some(
                (reflection) =>
                    reflection.position?.log === position.log &&
                    reflection.position.epoch === position.epoch,
            );
            if (isLogReflected && !isEpochReflected) {
                this.#executed.delete(id);
                isEvicted = true;
            }
        }
        if (isEvicted) {
            this.#queueVersion += 1;
            this.#changed.notify();
            this.#onEvent?.({ kind: "evicted" });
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

        return new Map(
            ids.map((id) => [
                id,
                Prediction.#mutationState(states.get(id), this.#executed.has(id)),
            ]),
        );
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

    /** Read a mutation's state from its row and execution map, settled once dropped. */
    static #mutationState(
        row:
            | {
                  readonly state: (typeof MUTATION_STATES)[number];
                  readonly error: Failure | null;
              }
            | undefined,
        isExecuted: boolean,
    ): MutationState {
        // read a settled mutation
        if (row === undefined) {
            return { kind: "settled" };
        }
        // read a rejected one with its failure
        else if (row.state === "rejected") {
            return { kind: "rejected", error: present(row.error, "a rejected mutation's failure") };
        }
        // read an acknowledged-in-memory mutation as executed
        else if (isExecuted) {
            return { kind: "executed" };
        }
        // read any other state
        else {
            return { kind: row.state };
        }
    }
}

/** Report whether a parsed JSON value is a non-null plain object. */
function isRecord(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Wait until a wake signal fires, or throw when the caller's signal aborts. */
function waitSignal(wake: AbortSignal, signal: AbortSignal): Promise<void> {
    // settle immediately if either signal is already aborted
    if (signal.aborted) {
        return Promise.reject(signal.reason);
    }
    // wake immediately if already notified
    else if (wake.aborted) {
        return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
        // race the wake notification against the caller's abort signal
        const onWake = () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        };
        const onAbort = () => {
            wake.removeEventListener("abort", onWake);
            reject(signal.reason);
        };
        wake.addEventListener("abort", onWake, { once: true });
        signal.addEventListener("abort", onAbort, { once: true });
    });
}
