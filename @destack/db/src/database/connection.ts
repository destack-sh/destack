import {
    type StatementTemplate,
    type DriverStatement,
    exists,
    fill,
    render,
    type SQL,
    sql,
    type SQLWrapper,
} from "../sql/index.ts";
import { Cache, type Clock, type Environment } from "@destack/environment";
import { PreparedQueryCache } from "../query/prepared.ts";
import { canonicalize, Digest, schema, Version } from "@destack/schema";
import {
    type Counter,
    type DomainAttributes,
    type Histogram,
    TelemetryScope,
} from "@destack/telemetry";
import { classifyError, DatabaseError, type NameTable } from "../error/error.ts";
import { DatabaseDriver } from "./driver.ts";
import { TransactionSpans } from "./spans.ts";
import type { ColumnCipher } from "./encryption.ts";
import type { Session } from "./session.ts";
import { type Insert, Table, TABLE } from "../table/table.ts";
import { SelectBuilder } from "../query/select.ts";
import { MutationQuery } from "../query/mutation.ts";
import {
    declareState,
    decodeState,
    localName,
    namespaceState,
    readEmpty,
    requireScope,
    readApplied,
    type AppliedTable,
    readState,
    readStored,
    readTables,
    requireFormat,
    unappliedTables,
    type DeclareOptions,
    type TableState,
    readStamp,
    type Stamp,
    deleteStamps,
    writeStamp,
} from "../migration/state.ts";
import { applyPlan } from "../migration/apply.ts";
import {
    changedTables,
    droppedTables,
    stayTables,
    type DatabasePlan,
    planTables,
    type TablePlan,
} from "../migration/plan.ts";
import { mergeStates, retainStates, type Merge } from "../migration/merge.ts";
import type { Selection } from "../query/selection.ts";
import { type ReplicaMark, type TransactionOptions, TransactionState } from "./transaction.ts";
import { TransactionIdentity } from "../log/transaction.ts";
import { Log } from "../log/log.ts";
import { CommitGroup, Transaction } from "../log/commit.ts";
import { Snapshot } from "../log/snapshot.ts";
import { type Announcer, CommitWatch } from "../log/watch.ts";
import { LogTail } from "../log/tail.ts";
import type { SequencedEntry } from "../log/entry.ts";
import { DATABASE_FORMAT, DATABASE_MANAGER, STAMP, STATE } from "../log/format.ts";
import {
    describeLog,
    LOG_TABLES,
    LOG_TOPIC,
    LOG_WINDOW_MILLISECONDS,
    type LogDurability,
} from "../log/schema.ts";
import type { ChangeDescription } from "../log/description.ts";
import { SqliteTriggerLog } from "../sqlite/log.ts";
import { Commit, typedChannel, type Channel } from "../channel/channel.ts";
import { Tracker, TRACKER_CHANNEL } from "../tracker/tracker.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { Key } from "../query/key.ts";
import { elementValue, jsonElements } from "../query/statement.ts";
import { qualify, relation } from "../table/namespace.ts";
import { Relations } from "../query/relation.ts";
import { Projection } from "../query/selection.ts";
import { ModelQueryBuilder, type Queries } from "../query/find.ts";
import type { Model } from "../query/model.ts";
import type { Row } from "../table/row.ts";

/** How a migration ended: applied, or skipped as the database applied the same declaration last. */
type MigrationOutcome = "applied" | "copied" | "stamped";

/** The weighted statement template cache budget per connection, in bytes. */
const TEMPLATE_BYTES = 131_072;

/** The minimum weight per cached template, bounding entry count to at most 512. */
const TEMPLATE_ENTRY_FLOOR = 256;

/** A transaction's own round trip, opening and committing it, as telemetry counts it. */
const TRANSACTION: DriverStatement = {
    text: "BEGIN; COMMIT",
    parameters: [],
    tables: [],
    isRead: false,
    operation: "TRANSACTION",
};

/** The referential actions that write the referencing rows. */
const WRITING_ACTIONS: ReadonlySet<string> = new Set(["cascade", "set null", "set default"]);

/** The write operations whose cascades differ, as statements' leading verbs have them. */
const WRITE_OPERATIONS = ["INSERT", "UPDATE", "DELETE"] as const;

/** A write operation, a delete standing in for an unknown one as it cascades furthest. */
export type WriteOperation = (typeof WRITE_OPERATIONS)[number];

/** A write of one table making a write of another through a trigger or referential action. */
interface CascadeLink {
    /** The written table's SQL name. */
    readonly written: string;
    /** The operations on it that make the write. */
    readonly operations: readonly WriteOperation[];
    /** The changed table's SQL name. */
    readonly changed: string;
    /** The operation the changed table takes. */
    readonly operation: WriteOperation;
}

/** Queries over one database connection or transaction. */
export class DatabaseConnection<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
> {
    /** The session driver. */
    readonly driver: DatabaseDriver;
    /** The relations the database declares, which relational reads follow. */
    readonly relations: Relations<Models>;
    /** The physical connection state. */
    readonly state: DatabaseConnectionState;
    /** The relational reads, made on first use. */
    #query: Queries<Models> | undefined;

    /** Bind a driver to the declared tables and relations. */
    constructor(driver: DatabaseDriver, tables: readonly Table[], relations: Relations<Models>) {
        // declare the tables on the driver's state, which later migrations add to
        this.state = driver.state;
        this.driver = driver;
        this.state.declare(tables);
        this.relations = relations;
    }

    /** Show the database recording the SQL names of the tables every read touches. */
    recording(reads: Set<string>): DatabaseConnection<Models> {
        const { session, state, transaction } = this.driver;

        return new DatabaseConnection(
            new DatabaseDriver(session, state, transaction, reads),
            this.tables,
            this.relations,
        );
    }

    /** The tables the database declares, in declaration order. */
    get tables(): readonly Table[] {
        return this.state.tables;
    }

    /** Read the tables the relations relate. */
    get query(): Queries<Models> {
        this.#query ??= ModelQueryBuilder.of(this, this.relations);

        return this.#query;
    }

    /** Open a named channel to the database's other connections, refusing a sole writer's. */
    channel(name: string): Channel<unknown> {
        const open = this.state.openChannel;
        if (open === undefined) {
            throw DatabaseError.of(
                "CHANNEL_BROKEN",
                `the connection is its database's only writer and has no channel '${name}'`,
            );
        }

        return open(name);
    }

    /** Whether other connections write the database beside this one, sharing its channel. */
    get isShared(): boolean {
        return this.state.openChannel !== undefined;
    }

    /** The tracker of the database's live instances and owners. */
    get tracker(): Tracker {
        return this.state.tracker();
    }

    /** Decide whether the database stores a table's rows as a replica, as its declaration lists. */
    replicates(table: Table): boolean {
        return this.state.replicated.has(table[TABLE].sqlName);
    }

    /** Read stable commit versions for tables when safe to cache, absent when uncacheable. */
    cacheVersions(tables: readonly string[]): readonly number[] | undefined {
        // start listening so subsequent reads can hit commit-versioned caches
        const { commits } = this.state;
        commits.listen();
        if (!commits.isComplete || tables.some((table) => !commits.isVersioned(table))) {
            return undefined;
        }
        const { transaction } = this.driver;
        if (transaction !== undefined) {
            // allow inside-transaction reads only on exclusive SQLite when this transaction did not write the tables
            const isExclusiveSqlite =
                this.dialect === "sqlite" &&
                (commits.isSole ||
                    this.state.name === "memory" ||
                    this.driver.session.isExclusive === true);
            if (
                !isExclusiveSqlite ||
                tables.some(
                    (table) => transaction.written.has(table) || transaction.scripted.has(table),
                )
            ) {
                return undefined;
            }
        }

        return commits.versions(tables);
    }

    /** The database's SQL dialect. */
    get dialect(): Dialect {
        return this.driver.dialect;
    }

    /** The log of the database. */
    get log(): Log {
        return new Log(this);
    }

    /** Select explicit fields, or the source table's records without them. */
    select<Fields extends Selection | undefined = undefined>(
        fields?: Fields,
    ): SelectBuilder<Fields> {
        return new SelectBuilder(this.driver, fields, false);
    }

    /** Select distinct explicit fields, or the source table's distinct records without them. */
    selectDistinct<Fields extends Selection | undefined = undefined>(
        fields?: Fields,
    ): SelectBuilder<Fields> {
        return new SelectBuilder(this.driver, fields, true);
    }

    /** Insert application records. */
    insert<Definition extends Table>(table: Definition): MutationQuery<Definition, void, "insert"> {
        return MutationQuery.of(this.driver, table, "insert");
    }

    /** Update application records. */
    update<Definition extends Table>(table: Definition): MutationQuery<Definition, void, "update"> {
        return MutationQuery.of(this.driver, table, "update");
    }

    /** Delete application records. */
    delete<Definition extends Table>(table: Definition): MutationQuery<Definition, void, "delete"> {
        return MutationQuery.of(this.driver, table, "delete");
    }

    /** Upsert rows as they are, writing only the columns each row has. */
    async upsert<Definition extends Table>(
        table: Definition,
        rows: readonly Insert<Definition>[],
    ): Promise<void> {
        // group the rows by the columns they have
        const records: readonly Row[] = rows;
        const groups = Map.groupBy(records, (row) => Object.keys(row).toSorted().join());

        // write each group
        for (const group of groups.values()) {
            await this.#upsertAlike(table, group);
        }
    }

    /** Upsert rows that have the same columns, in one insert. */
    async #upsertAlike(table: Table, rows: readonly Row[]): Promise<void> {
        // update the written columns outside the key on conflict
        const definition = table[TABLE];
        const target = definition.key.map((name) => definition.column(name));
        const written = Object.keys(rows[0] ?? {});
        const set = Object.fromEntries(
            written
                .filter((name) => !definition.key.includes(name))
                .map((name) => [
                    name,
                    sql`excluded.${sql.identifier(definition.column(name).definition.name)}`,
                ]),
        );

        // leave the stored row when only the key or an unchanged append-only row is written
        const insert = this.insert(table).values(rows);
        if (Object.keys(set).length === 0 || definition.isAppendOnly) {
            await insert.onConflictDoNothing();
        }
        // update the other written columns otherwise
        else {
            await insert.onConflictDoUpdate({ target, set });
        }
    }

    /** Read rows by key in one statement, binding the keys as one JSON array. */
    async get<Definition extends Table>(
        table: Definition,
        rows: readonly Key<Definition>[],
    ): Promise<Row[]> {
        // skip the round trip of no keys
        if (rows.length === 0) {
            return [];
        }

        return this.select().from(table).where(this.#keyed(table, rows));
    }

    /** Register an async guard checked before any write executes on this connection. */
    beforeWrite(guard: (() => Promise<void>) | undefined): void {
        this.state.beforeWrite = guard;
    }

    /** Register a callback invoked after any write commits on this connection. */
    afterWrite(listener: (() => void) | undefined): void {
        this.state.afterWrite = listener;
    }

    /** Key the database's sensitive columns once, as SQLCipher's `PRAGMA key` does. */
    key(cipher: ColumnCipher): void {
        // refuse a second key
        if (this.state.cipher !== undefined && this.state.cipher !== cipher) {
            throw new TypeError("the database already has a key");
        }
        this.state.cipher = cipher;
    }

    /** Delete rows by key in one statement, binding the keys as one JSON array. */
    async remove<Definition extends Table>(
        table: Definition,
        rows: readonly Key<Definition>[],
    ): Promise<void> {
        // skip the round trip of no keys
        if (rows.length === 0) {
            return;
        }

        await this.delete(table).where(this.#keyed(table, rows));
    }

    /** Match a table's rows by key against the tuples of one bound JSON array. */
    #keyed(table: Table, rows: readonly Row[]): SQL {
        // match each key column against its value in the JSON array's tuples
        const definition = table[TABLE];
        const columns = definition.key.map((property) => definition.column(property));
        const values = columns.map((column, index) => elementValue(column, index, this.dialect));
        const tuples = sql.param(JSON.stringify(rows.map((row) => Key.tuple(table, row))));

        return sql`(${sql.join(columns, sql`, `)}) IN (SELECT ${sql.join(values, sql`, `)} FROM ${jsonElements(tuples, "wanted")})`;
    }

    /** Execute a script in one round trip, announcing the tables it writes rows of. */
    async executeScript(script: string, written: ReadonlySet<string>): Promise<void> {
        // stamp an enclosing transaction, then commit the script as a write of its written tables
        await this.driver.transaction?.identity.stamp();
        const statement = {
            text: script,
            parameters: [],
            tables: [...written],
            isRead: false,
            operation: "SCRIPT",
        };
        await this.driver.commit((session) => session.exec(script), written, written, statement);
    }

    /** Run SQL and parse each row by a schema. */
    async execute<Parsed>(statement: SQLWrapper, row: schema.Schema<Parsed>): Promise<Parsed[]> {
        return (await this.all(statement)).map((value) => row.parse(value));
    }

    /** Run SQL and read its rows by column name, as the database returns them. */
    all(statement: SQLWrapper): Promise<Record<string, unknown>[]> {
        return this.driver.all(fill(render(statement, this.dialect, this.state)));
    }

    /** Decide whether a query has rows, in one statement. */
    async exists(query: SQLWrapper): Promise<boolean> {
        // select the existence and decode it as the dialect answers it
        const check = exists(query);
        const [row] = await this.values(sql`SELECT ${check}`);
        if (row === undefined) {
            throw new TypeError("an existence check returned no row");
        }

        return schema.boolean().parse(check.decode(row[0], this.dialect));
    }

    /** Run SQL and read its rows as an array of values. */
    values(statement: SQLWrapper): Promise<unknown[][]> {
        return this.driver.values(fill(render(statement, this.dialect, this.state)));
    }

    /** Run a SQL write. */
    run(statement: SQLWrapper): Promise<void> {
        return this.driver.execute(fill(render(statement, this.dialect, this.state)));
    }

    /** Show the live database with its transaction's writes. */
    snapshot(): Snapshot {
        return new Snapshot(this, undefined);
    }

    /** Commit an attempt from the latest position, running it again while it loses a race. */
    commit<Value>(
        attempt: (transaction: Transaction) => Promise<Value>,
        signal?: AbortSignal,
    ): Promise<Value> {
        return Transaction.retry(
            this,
            "UPDATE_CONFLICT",
            async () => {
                // run the attempt from the log's current position
                const transaction = await Transaction.open(this);
                const value = await attempt(transaction).catch(async (error: unknown) => {
                    // rethrow an aborted attempt's failure
                    if (signal?.aborted === true) {
                        throw error;
                    }

                    // refuse a failure on stale reads as UPDATE_CONFLICT, else rethrow it
                    const checked = await transaction.requireCurrent().then(
                        () => undefined,
                        (failure: unknown) => failure,
                    );
                    throw DatabaseError.is(checked, "UPDATE_CONFLICT") ? checked : error;
                });

                // commit it
                await transaction.commit();

                return value;
            },
            signal,
        );
    }

    /** Plan and apply a manager's tables at once. */
    async migrate(tables: readonly Table[], options: MigrateOptions): Promise<TablePlan> {
        // run the migration in its manager's span, its duration by whether it applied or found its stamp
        const manager = options.manager ?? DATABASE_MANAGER;
        let outcome: MigrationOutcome = "applied";

        return await this.state.scope.span(
            "destack.database.migrate",
            { "db.namespace": this.state.name, "destack.migration.manager": manager },
            async (span) => {
                // create TEMP log tables before migrating session-logged SQLite databases so migration queries see them
                if (
                    this.dialect === "sqlite" &&
                    this.state.triggerLog !== undefined &&
                    this.state.log === "session" &&
                    !this.state.triggerLog.isStarted
                ) {
                    await this.driver.session.exec(this.state.triggerLog.tables.join(";\n"));
                }

                // migrate, then record its outcome, the stamp it found and its steps
                const migrated = await this.#migrate(tables, options);
                ({ outcome } = migrated);
                const { plan } = migrated;

                // register lazy SQLite log triggers and start the session log epoch once
                if (this.dialect === "sqlite" && this.state.triggerLog !== undefined) {
                    this.state.triggerLog.add(triggerLogs(tables, options));
                    if (this.state.log === "session") {
                        this.state.logging = "logged";

                        // start a new epoch for a new session, whose positions restart
                        if (!this.state.triggerLog.isStarted) {
                            this.state.triggerLog.isStarted = true;
                            await this.log.renew();
                        }
                    }
                }
                span.setAttributes({
                    "destack.migration.stamp": migrated.stamp,
                    "destack.migration.steps": plan.steps.length,
                });

                // record a migration that changed the tables, once
                if (outcome === "applied" && plan.steps.length > 0) {
                    this.state.scope.log.info("destack.database.migrated", {
                        "destack.migration.manager": manager,
                        "destack.migration.steps": plan.steps.length,
                        "destack.migration.targets": plan.steps.map((step) => step.target),
                    });
                }

                return plan;
            },
            { duration: { attributes: () => ({ "destack.migration.outcome": outcome }) } },
        );
    }

    /** Digest a declaration's stamp, describing it unless given its description. */
    static async stamp(
        tables: readonly Table[],
        options: StampOptions,
        dialect: Dialect,
        environment: Pick<DatabaseEnvironment, "build" | "crypto">,
        describe?: () => Promise<Description>,
    ): Promise<string> {
        // stamp by the build only when every table's package is a release, since source changes under one build
        const {
            manager: _manager,
            states = [],
            local = [],
            purged = [],
            reloaded: _reloaded,
            replicated,
            others,
            log,
            triggers,
            ...declaring
        } = options;
        const { build } = environment;
        const releases = [...tables, ...local].map(
            (table) => [table[TABLE].sqlName, table[TABLE].package.version] as const,
        );
        const isBuilt =
            build !== null && releases.every(([, version]) => Version.isRelease(version));

        // describe the tables of a source build
        const replicas = tables
            .map((table) => table[TABLE].sqlName)
            .filter((name) => replicated.has(name));
        const declared = isBuilt
            ? []
            : await (describe?.() ??
                  DatabaseConnection.describe(
                      tables,
                      { ...declaring, states, local, replicated },
                      dialect,
                  ));

        // stamp the format and the build's tables, else their description, in any order
        const described = isBuilt
            ? {
                  build,
                  releases: sorted(releases),
                  local: sorted(local.map((table) => table[TABLE].sqlName)),
                  replicated: sorted(replicas),
                  isReplica: declaring.isReplica === true,
                  states: sorted(states.map((state) => sorted(state))),
              }
            : {
                  // read the states, which a description lists first
                  states: sorted(declared.slice(0, states.length).map((state) => sorted(state))),
                  declared: declared.slice(states.length).map((state) => sorted(state)),
              };
        const stamped = {
            format: DATABASE_FORMAT.tag,
            ...described,
            ...(log === "session" ? { log } : {}),
            ...(dialect === "sqlite" && triggers === "persistent" ? { triggers } : {}),
            ...(others.length === 0 ? {} : { left: sorted(others) }),
            ...(purged.length === 0 ? {} : { purged: sorted(purged) }),
        };

        return await Digest.of(JSON.stringify(stamped), environment.crypto);
    }

    /** Plan and apply a manager's tables unless it applied the same declaration last. */
    async #migrate(
        tables: readonly Table[],
        options: MigrateOptions,
    ): Promise<{
        readonly plan: TablePlan;
        readonly outcome: MigrationOutcome;
        readonly stamp: Stamp["kind"];
    }> {
        // take the replicated tables: the given ones, else the database's
        const {
            manager = DATABASE_MANAGER,
            scope: owner,
            states = [],
            local = [],
            purged = [],
            reloaded,
            ...declaring
        } = options;
        const { scope } = this.state;
        const replicated = declaring.replicated ?? this.state.declaredReplicas;
        const replicas = new Set(
            tables.map((table) => table[TABLE].sqlName).filter((name) => replicated.has(name)),
        );

        // describe the declaration once, for its stamp or its plan
        let described: Promise<Description> | undefined;
        const describe = () =>
            (described ??= scope.span("destack.database.declare", {}, () =>
                DatabaseConnection.describe(
                    tables,
                    { ...declaring, states, local, replicated },
                    this.dialect,
                ),
            ));

        // stamp the declaration with the tables left to others
        const stampOf = (others: readonly string[]) =>
            scope.span("destack.database.stamp", {}, () =>
                DatabaseConnection.stamp(
                    tables,
                    {
                        ...options,
                        replicated,
                        others,
                        log: this.state.log,
                        triggers: this.state.triggers,
                    },
                    this.dialect,
                    this.state.environment,
                    describe,
                ),
            );

        // copy a migrated template into an empty database before reading it, as PostgreSQL's template databases do
        let emptyStamp: Promise<string> | undefined;
        const templateStamp = () => (emptyStamp ??= stampOf([]));
        const migrate = async (template: DatabaseConnection) => {
            // reuse this migration's description and stamp when building the empty template
            const merged = mergeStates(await describe());
            const plan = await template.plan({ ...merged, purged }, manager);
            await template.apply(plan, manager, owner, await templateStamp());
            template.state.declare(tables);
        };
        const isCopied = await scope.span("destack.database.copy", {}, () =>
            this.copyTemplate(templateStamp, migrate),
        );
        if (isCopied) {
            // give the copy's log a new identity and its scope, then declare the tables
            await this.log.restart(owner);
            this.state.declare(tables);
            if (replicas.size > 0) {
                this.state.readApplied(await readApplied(this, await readTables(this)));
            }

            return { plan: emptyPlan(this.dialect), outcome: "copied", stamp: "new" };
        }

        // read the stamp and the format before the state tables
        const existing = await readTables(this);
        const stamped = await readStamp(this, manager, existing);

        // list the replicated tables another manager applied, which the plan leaves to it
        const applied = replicas.size === 0 ? [] : await readApplied(this, existing);
        const left = applied
            .filter((each) => each.manager !== manager && replicas.has(each.table))
            .map((each) => each.table)
            .toSorted();
        const stamp = await stampOf(left);

        // skip a declaration the manager's tables meet with the same tables left to others
        if (stamped.kind === "stamped" && stamped.digests.includes(stamp)) {
            // refuse another owner's log, then declare the tables and their replicas
            requireScope(owner, stamped.scope);
            this.state.declare(tables);
            if (replicas.size > 0) {
                this.state.readApplied(applied);
            }

            return { plan: emptyPlan(this.dialect), outcome: "stamped", stamp: stamped.kind };
        }

        // plan the declared and given tables
        const merged = mergeStates(await describe());
        const plan = await scope.span("destack.database.plan", {}, () =>
            this.plan(
                {
                    ...merged,
                    purged,
                    ...(reloaded === undefined ? {} : { reloaded }),
                    ...(options.stay === undefined ? {} : { stay: options.stay }),
                },
                manager,
            ),
        );

        // log a migration before it changes the tables, as a large one takes long
        if (plan.steps.length > 0) {
            scope.log.info("destack.database.migrating", {
                "destack.migration.manager": manager,
                "destack.migration.steps": plan.steps.length,
            });
            await options.beforeApply?.(plan);
        }

        // apply the plan, skipping the stamp while undeclared tables stay
        await scope.span("destack.database.apply", {}, () =>
            this.apply(plan, manager, owner, plan.stays === undefined ? stamp : undefined),
        );
        this.state.declare(tables);
        this.state.recordApplied(
            plan.state.map(({ state }) => state.table.name),
            plan.dropped,
        );

        return { plan, outcome: "applied", stamp: stamped.kind };
    }

    /** Copy a stamp's migrated template into the empty database, answering whether it did. */
    async copyTemplate(
        _stamp: () => Promise<string>,
        _migrate: (template: DatabaseConnection) => Promise<void>,
    ): Promise<boolean> {
        return false;
    }

    /** Describe a migration's stored states, its local tables and its tables, in this order. */
    static describe(
        tables: readonly Table[],
        options: DescribeOptions,
        dialect: Dialect,
    ): Description {
        // describe the local tables as plain tables
        const { states, local, ...declaring } = options;

        return [
            ...states,
            ...(local.length === 0 ? [] : [declareState(local, dialect)]),
            declareState(tables, dialect, declaring),
        ];
    }

    /** List the tables with an unapplied declaration, by name in the database's namespace. */
    async unapplied(tables: readonly Table[], options: DeclareOptions = {}): Promise<string[]> {
        // refuse a database in an older format
        await requireFormat(this, await readTables(this));
        const { namespace } = this.state;
        const declared = declareState(tables, this.dialect, {
            replicated: this.state.declaredReplicas,
            ...options,
        });

        return unappliedTables(
            (await readState(this)).map((applied) => applied.state),
            declared.map((entry) => namespaceState(entry, namespace)),
        );
    }

    /** Declare those of some tables the database has, as a resource migrated them before. */
    async declareApplied(tables: readonly Table[]): Promise<void> {
        // skip re-reading applied tables when this connection already migrated and declared them
        const { namespace } = this.state;
        if (this.state.isAppliedRead && tables.every((table) => this.state.isDeclared(table))) {
            return;
        }

        // refuse a database in an older format
        const names = await readTables(this);
        await requireFormat(this, names);

        // declare the given tables among the ones it has
        const existing = new Set(names);
        this.state.declare(
            tables.filter((table) => existing.has(relation(table[TABLE].sqlName, namespace))),
        );
        await this.#readApplied(names);
    }

    /** Read from the applied states which tables the database replicates. */
    async #readApplied(names?: readonly string[]): Promise<void> {
        this.state.readApplied(await readApplied(this, names ?? (await readTables(this))));
    }

    /** Plan a manager's migration from its applied tables to the declared ones. */
    async plan(
        state: Pick<Merge, "declared"> &
            Partial<Merge> & {
                /** The packages whose undeclared tables and columns to drop. */
                readonly purged?: readonly string[];
                /** Whether to retain undeclared tables and columns. */
                readonly isRetaining?: boolean;
                /** The replicated tables to empty when a change cannot convert their rows. */
                readonly reloaded?: ReadonlySet<string>;
                /** Read the SQL names of undeclared applied tables that must stay. */
                readonly stay?: () => Promise<ReadonlySet<string>>;
            },
        manager: string,
    ): Promise<DatabasePlan> {
        // read the tables and refuse an older log format
        const { namespace } = this.state;
        const existing = await readTables(this);
        await requireFormat(this, existing);

        // leave the tables another manager applied
        const stored = (await readStored(this, existing)).map((entry) => ({
            ...entry,
            local: localName(entry.table, namespace),
        }));
        const foreign = new Set(
            stored.filter((entry) => entry.manager !== manager).map((entry) => entry.local),
        );
        const planned = state.declared.filter(
            (entry) => !(entry.isReplicated === true && foreign.has(entry.table.name)),
        );

        // name the declared tables and their previous names
        const stated = planned.map((entry) => namespaceState(entry, namespace));
        const names = new Set(
            planned.flatMap((entry) =>
                entry.moved?.table === undefined
                    ? [entry.table.name]
                    : [entry.table.name, entry.moved.table],
            ),
        );

        // plan against the manager's applied tables and the declared ones, decoding only those
        const statedByName = new Map(stated.map((entry) => [entry.table.name, entry]));
        const isPlanned = (entry: (typeof stored)[number]) =>
            entry.manager === manager || names.has(entry.local);
        const applied = [];
        for (const entry of stored.filter(isPlanned)) {
            const decoded = await decodeState(this, entry, statedByName.get(entry.table));
            applied.push({ ...entry, ...decoded });
        }

        // refuse declared tables another manager owns, taking over the ones it only replicates
        const taken = applied
            .filter(
                (entry) =>
                    entry.manager !== manager &&
                    names.has(entry.local) &&
                    entry.state.isReplicated !== true,
            )
            .map((entry) => ({
                table: entry.local,
                reason: `manager '${entry.manager}' applied it, and '${manager}' plans it`,
            }));

        // retain the undeclared tables and columns of packages without a purge
        const purged = new Set(state.purged ?? []);
        const retained = applied.filter(
            (entry) => entry.manager === manager && !purged.has(entry.state.package.id),
        );
        const declared = state.isRetaining === true ? retainStates(stated, retained) : stated;

        // read the changed tables without rows
        const changed = changedTables(applied, declared);

        // find the applied tables the plan drops, letting pending tables stay
        let activeDeclared = declared;
        let left = applied.filter(
            (entry) => !names.has(entry.local) && !activeDeclared.includes(entry.state),
        );
        let dropped = droppedTables(activeDeclared, left, purged).ordered;
        let stays: readonly string[] | undefined;
        if (dropped.length > 0 && state.stay !== undefined) {
            const pending = await state.stay();
            const matched = new Set(
                dropped.filter((name) => pending.has(localName(name, namespace))),
            );
            const staying = stayTables(left, matched);
            if (staying.length > 0) {
                stays = staying.map((entry) => entry.state.table.name);
                const stayed = new Set(stays);
                activeDeclared = [...activeDeclared, ...staying.map((entry) => entry.state)];
                left = left.filter((entry) => !stayed.has(entry.state.table.name));
                dropped = droppedTables(activeDeclared, left, purged).ordered;
            }
        }

        // decode the other managers' tables only when they may reference a changed or dropped one
        const isAlone = changed.size === 0 && dropped.length === 0;
        const others: TableState[] = [];
        for (const entry of isAlone ? [] : stored.filter((each) => !isPlanned(each))) {
            others.push((await decodeState(this, entry)).state);
        }

        // plan, recording each read table's applied time
        const read = isAlone ? stored.filter(isPlanned) : stored;
        const reloaded = new Set(
            [...(state.reloaded ?? [])].map((name) => relation(name, namespace)),
        );
        const plan = planTables({
            applied,
            others,
            existing,
            declared: activeDeclared,
            purged,
            changed,
            empty: await readEmpty(this, [...changed]),
            conflicts: [...(state.conflicts ?? []), ...taken].map((conflict) => ({
                ...conflict,
                table: relation(conflict.table, namespace),
            })),
            dialect: this.dialect,
            log: this.state.log,
            triggers: this.state.triggers,
            reloaded,
            ...(namespace === undefined ? {} : { namespace }),
        });

        return {
            ...plan,
            ...(stays === undefined ? {} : { stays }),
            appliedAt: Object.fromEntries(read.map((entry) => [entry.table, entry.appliedAt])),
        };
    }

    /** Report whether a manager's tables meet the declaration of a stamp. */
    async isStamped(manager: string, stamp: string): Promise<boolean> {
        const stamped = await readStamp(this, manager, await readTables(this));

        return stamped.kind === "stamped" && stamped.digests.includes(stamp);
    }

    /** Apply a manager's plan in one transaction, then write its stamp. */
    async apply(plan: DatabasePlan, manager: string, scope: string, stamp?: string): Promise<void> {
        // delete the manager's stamps, whose declarations the changed tables may no longer meet
        if (!plan.isAdding) {
            await deleteStamps(this, manager);
        }

        // apply and stamp the plan
        await applyPlan(this, plan, manager, scope);
        if (stamp !== undefined) {
            await writeStamp(this, manager, stamp);
        }

        // forget the tables it dropped
        const { namespace } = this.state;
        this.state.undeclare(plan.dropped.map((name) => localName(name, namespace)));
        await this.#readApplied();
    }

    /** Read at one moment, on a connection of its own where writers would wait for the reads. */
    readOnly<Value>(operation: (reader: DatabaseConnection) => Promise<Value>): Promise<Value> {
        return this.transaction(operation, {
            isReadOnly: true,
            isolationLevel: "repeatable read",
        });
    }

    /** Commit a callback, or roll back on failure or on its rollback, then resolve undefined. */
    async transaction<Value>(
        operation: (transaction: DatabaseConnection<Models>) => Promise<Value>,
        options: TransactionOptions = {},
    ): Promise<Value> {
        // reject use after the enclosing transaction
        this.driver.transaction?.assertActive();

        // combine the caller's and the enclosing signal
        const signals = [this.driver.transaction?.signal, options.signal].filter(
            (signal): signal is AbortSignal => signal !== undefined,
        );
        const signal = signals.length ? AbortSignal.any(signals) : undefined;
        signal?.throwIfAborted();

        // open the transaction, or a savepoint sharing the outermost one's writes and identity
        const isNested = this.driver.transaction !== undefined;
        const written = this.driver.transaction?.written ?? new Set<string>();
        const scripted = this.driver.transaction?.scripted ?? new Set<string>();
        let attempt: TransactionIdentity | undefined;
        const execute = (connection: Session) =>
            connection.transaction(
                async (session) => {
                    // defer constraints to the commit when asked, sent ahead of the work
                    const deferring =
                        options.constraints === "deferred"
                            ? session.run(
                                  session.dialect === "sqlite"
                                      ? "PRAGMA defer_foreign_keys = ON"
                                      : "SET CONSTRAINTS ALL DEFERRED",
                                  [],
                              )
                            : undefined;

                    // give the outermost transaction its log identity, stamped at its first write
                    const identity =
                        this.driver.transaction?.identity ??
                        new TransactionIdentity(session, this.state);
                    attempt = isNested ? undefined : identity;
                    const isStamped = identity.isStamped;
                    const replay = identity.replay;
                    const staged = identity.stagedCount;
                    const mark = this.driver.transaction?.replicaMark;
                    const isMarked = mark?.isMarked ?? false;
                    const { logging } = this.state;

                    // run the work
                    const result = await this.#transact(
                        session,
                        operation,
                        written,
                        scripted,
                        identity,
                        mark,
                        signal,
                    ).catch(async (error: unknown) => {
                        // undo what a rolled back transaction or savepoint recorded
                        await deferring;
                        this.state.logging = logging;
                        if (isNested) {
                            identity.restore(replay, staged);
                        }
                        if (isNested && !isStamped) {
                            identity.unstamp();
                        }
                        if (isNested && !isMarked) {
                            mark?.unmark();
                        }
                        throw error;
                    });
                    await deferring;
                    if (!isNested) {
                        if (
                            options.isUnchecked !== true &&
                            (written.size > 0 || scripted.size > 0)
                        ) {
                            await this.state.beforeWrite?.();
                        }
                        await identity.close(new Set([...written, ...scripted]));
                    }

                    return result;
                },
                {
                    isReadOnly: options.isReadOnly ?? false,
                    isolationLevel: options.isolationLevel ?? "repeatable read",
                },
            );

        // classify a nested failure, which the outermost transaction runs again on a lost race
        const enclosing = this.driver.transaction;
        if (enclosing !== undefined) {
            try {
                return await enclosing.run(() => execute(this.driver.session), "report");
            } catch (error) {
                throw classifyError(error, this.state.declared);
            }
        }

        // forget a lost attempt's writes and token, then announce the written tables once committed
        return Transaction.retry(
            this,
            "TRANSACTION_CONFLICT",
            async () => {
                // forget a lost attempt's writes and token
                written.clear();
                scripted.clear();
                try {
                    const committed = await this.driver.commit(
                        execute,
                        written,
                        scripted,
                        TRANSACTION,
                        async () => await attempt?.sequence(),
                    );
                    // re-check lease after commit so a process pause fails the caller
                    if (options.isUnchecked !== true && (written.size > 0 || scripted.size > 0)) {
                        await this.state.beforeWrite?.();
                    }
                    attempt?.commit();
                    if (written.size > 0) {
                        await this.state.compactIfDue(this.log);
                    }

                    return committed;
                } catch (error) {
                    // throw the stamp's failure
                    attempt?.abandon();
                    const failure = await attempt?.failure();
                    throw failure === undefined
                        ? error
                        : classifyError(failure, this.state.declared);
                }
            },
            signal,
        );
    }

    /** Bind a transaction session and drain its queries. */
    #transact<Value>(
        session: Session,
        operation: (transaction: DatabaseConnection<Models>) => Promise<Value>,
        written: Set<string>,
        scripted: Set<string>,
        identity: TransactionIdentity,
        mark: ReplicaMark | undefined,
        signal?: AbortSignal,
    ): Promise<Value> {
        // run it in the context and replica mark it opened in, its outer transaction's for a nested one
        const { telemetry } = this.state.environment;
        const context = this.driver.transaction?.context ?? telemetry.context.active();
        const state = new TransactionState(written, scripted, identity, context, signal);
        state.replicaMark = mark;
        const transaction = new DatabaseConnection(
            new DatabaseDriver(session, this.state, state, this.driver.reads),
            this.tables,
            this.relations,
        );

        return state.execute(() => operation(transaction));
    }
}

/** Where a connection's database runs: in the process, or across a network. */
export type Locality = "embedded" | "networked";

/** How a manager migrates its tables. */
export interface MigrateOptions extends DeclareOptions {
    /** The scope of the database's rows: its owner's identity. */
    readonly scope: string;
    /** The states stored beside the tables, such as a resource's desired ones. */
    readonly states?: readonly (readonly TableState[])[];
    /** The plain tables beside a replica's tables, which keep their keys. */
    readonly local?: readonly Table[];
    /** The manager of the tables, the database's own by default. */
    readonly manager?: string;
    /** The packages whose kept tables the migration drops, by id, as a data deletion asks. */
    readonly purged?: readonly string[];
    /** The replicated tables, by SQL name, to empty when a change cannot convert their rows. */
    readonly reloaded?: ReadonlySet<string>;
    /** Read the SQL names of undeclared applied tables that must stay. */
    readonly stay?: () => Promise<ReadonlySet<string>>;
    /** Optional hook invoked right before applying a non-empty migration plan. */
    readonly beforeApply?: (plan: TablePlan) => Promise<void>;
}

/** A migration's described states: its stored ones, its local tables' and its tables'. */
type Description = (readonly TableState[])[];

/** What a description reads beside the tables: the stored states and the local tables. */
interface DescribeOptions extends DeclareOptions {
    /** The stored states, described first. */
    readonly states: readonly (readonly TableState[])[];
    /** The local tables, described as plain tables. */
    readonly local: readonly Table[];
}

/** What a declaration's stamp digests beside its tables. */
export interface StampOptions extends Omit<MigrateOptions, "scope"> {
    /** The replicated tables of the database. */
    readonly replicated: ReadonlySet<string>;
    /** The replicated tables other managers apply, which the stamp leaves to them. */
    readonly others: readonly string[];
    /** Whether a SQLite database keeps its change log on disk or in session-scoped memory. */
    readonly log?: LogDurability;
    /** How SQLite log triggers are installed: lazily as TEMP triggers, or persistently. */
    readonly triggers?: "lazy" | "persistent";
}

/** Whether a connection writes its database, or only reads one others write unseen. */
export type DatabaseConnectionRole = "writer" | "reader";

/** What a connection runs on: its clock, randomness, crypto, compression, telemetry and build. */
export type DatabaseEnvironment = Pick<
    Environment,
    "clock" | "scheduler" | "crypto" | "random" | "compression" | "telemetry" | "build"
>;

/** How a physical connection runs: where, over which channels, and who announces commits. */
export interface DatabaseConnectionOptions {
    /** Where the connection runs. */
    readonly locality: Locality;
    /** Whether the connection writes its database, or only reads it, caching none of its reads. */
    readonly role: DatabaseConnectionRole;
    /** Open a named channel shared with the database's other writers, absent for one alone. */
    readonly openChannel: ((name: string) => Channel<unknown>) | undefined;
    /** Who announces the commits of logged tables. */
    readonly announcer: Announcer;
    /** The declared tables. */
    readonly tables: readonly Table[];
    /** The dialect the tables render in. */
    readonly dialect: Dialect;
    /** Whether a SQLite database keeps its change log on disk or in session-scoped memory. */
    readonly log?: LogDurability;
    /** How SQLite log triggers are installed: lazily as TEMP triggers, or persistently. */
    readonly triggers?: "lazy" | "persistent";
    /** The SQL names of the tables the database replicates from elsewhere. */
    readonly replicated: ReadonlySet<string>;
    /** The namespace of the database's relations, absent for none. */
    readonly namespace?: string;
    /** The PostgreSQL schema of the database's relations, absent for SQLite. */
    readonly schema?: string;
    /** The database's name, as telemetry reports its statements under. */
    readonly name: string;
    /** The clock, randomness, crypto and telemetry the connection runs on. */
    readonly environment: DatabaseEnvironment;
}

/** Whether a database or a write logs: through change triggers, through none, or unknown. */
export type Logging = "logged" | "unlogged" | "unknown";

/** The bounded attributes recorded on database statement metrics. */
const STATEMENT_ATTRIBUTES = {
    "db.system.name": ["sqlite", "postgresql"],
    "db.namespace": "bounded",
    "db.operation.name": "bounded",
    "db.collection.name": "bounded",
    "error.type": "bounded",
} as const;

/** The attributes cached for each database statement metric shape. */
type StatementAttributes = DomainAttributes<typeof STATEMENT_ATTRIBUTES>;

/** The operations, shutdown and commit watch of one physical connection. */
export class DatabaseConnectionState {
    /** Where the connection's database runs. */
    readonly locality: Locality;
    /** The clock, randomness, crypto and telemetry the connection runs on. */
    readonly environment: DatabaseEnvironment;
    /** The database's name, as OpenTelemetry's `db.namespace` reports it. */
    readonly name: string;
    /** The spans and durations of the database's package on the environment's telemetry. */
    readonly scope: TelemetryScope;
    /** The commits that lost a race on their reads and ran again, counted by database. */
    readonly retries: Counter<{ readonly "db.namespace"?: string }>;
    /** The rows statements returned or changed, counted by operation and table. */
    readonly rows: Counter<StatementAttributes>;
    /** The host seconds statements and transactions ran, by operation and table. */
    readonly durations: Histogram<StatementAttributes>;
    /** The spans this process's latest logging transactions ran in. */
    readonly transactionSpans: TransactionSpans;
    /** Optional guard checked before any write executes on this connection. */
    beforeWrite: (() => Promise<void>) | undefined;
    /** Optional listener invoked after any write commits on this connection. */
    afterWrite: (() => void) | undefined;
    /** The SQL names of the tables the declaration replicates, empty over bare tables. */
    readonly declaredReplicas: ReadonlySet<string>;
    /** The SQL names of the tables the database replicates, as declared and as applied. */
    #replicated: ReadonlySet<string>;
    /** The tables each operation on each declared table changes, itself first, through cascades. */
    #cascades: ReadonlyMap<WriteOperation, ReadonlyMap<string, readonly string[]>> = new Map();
    /** The SQL names of the tables whose deletes can fire dependent triggers. */
    #dependent: ReadonlySet<string> = new Set();
    /** The commits this connection's readers wait for. */
    readonly commits: CommitWatch;
    /** The PostgreSQL group-commit coordinator for concurrent change-set commits. */
    readonly commitGroup = new CommitGroup();
    /** The process's latest read of the log, which its followers share. */
    readonly tail = new LogTail<SequencedEntry>();
    /** Digests of logged table layouts computed once per connection. */
    readonly layouts = new Map<Table, Promise<string>>();
    /** Open a channel of a name to the database's other connections, absent for a sole writer. */
    readonly openChannel: ((name: string) => Channel<unknown>) | undefined;
    /** The database's namespace in a shared SQLite store, absent for a separate database. */
    readonly namespace: string | undefined;
    /** The PostgreSQL schema every statement names its relations in, absent for SQLite. */
    readonly schema: string | undefined;
    /** The tables with a full-text index, whose rows SQLite commits update, by SQL name. */
    #fullText: ReadonlyMap<string, Table> = new Map();
    /** The declared names of the tables and their columns, by SQL name. */
    #declared: NameTable = new Map();
    /** The SQL names of the tables without change triggers: unlogged and the database's own. */
    readonly unlogged = new Set<string>([...LOG_TABLES, STAMP, STATE]);
    /** The declared tables, by SQL name. */
    readonly #tables = new Map<string, Table>();
    /** The declared tables in declaration order, renewed as tables are added. */
    #list: readonly Table[] = [];
    /** The dialect the tables render in. */
    readonly #dialect: Dialect;
    /** Whether a SQLite database keeps its change log on disk or in session-scoped memory. */
    readonly log: LogDurability;
    /** How SQLite log triggers are installed: lazily as TEMP triggers, or persistently. */
    readonly triggers: "lazy" | "persistent";
    /** Whether the database announces its logged tables' commits itself. */
    readonly #isAnnouncing: boolean;
    /** The prepared query of each query shape, such as a snapshot's reads. */
    readonly preparedQueries: PreparedQueryCache;
    /** The rendered statement template of each statement shape. */
    readonly templates: Cache<StatementTemplate>;
    /** The cached automatic projections of tables read on this connection. */
    readonly #projections = new WeakMap<Table, Projection>();
    /** The cached statement telemetry attributes by operation and table. */
    readonly #statementAttributes = new Map<string, StatementAttributes>();
    /** The cipher of sensitive columns, absent until the database is keyed. */
    cipher: ColumnCipher | undefined = undefined;
    /** Whether the database has a log, unknown until a write first looks. */
    logging: Logging = "unknown";
    /** The SQLite lazy log triggers, absent for PostgreSQL and persistent SQLite. */
    readonly triggerLog: SqliteTriggerLog | undefined;
    /** The end of the latest serialized work, which the next one waits for. */
    #serialized: Promise<unknown> = Promise.resolve();
    /** The operations to finish before close. */
    readonly #pending = new Set<Promise<void>>();
    /** Aborts once close begins, ending live followers cleanly. */
    readonly #closed = new AbortController();
    /** When the log's oldest windowed change leaves its window, zero before a commit looked. */
    #compactionDue = 0;
    /** Whether a compaction runs. */
    #isCompacting = false;
    /** The shutdown. */
    #closing?: Promise<void>;
    /** The tracker of the database's live instances and owners, opened on first use. */
    #tracker?: Tracker;
    /** The SQL names of the tables applied in the database, as read on this connection. */
    #applied = new Set<string>();
    /** Whether applied replica states have been read from the database on this connection. */
    #isAppliedRead = false;

    /** The clock the log stamps changes at, the environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Create the state of a new connection over declared tables. */
    constructor(options: DatabaseConnectionOptions) {
        // store the channels, the namespace and what writes to the declared tables change
        const { openChannel, tables } = options;
        this.locality = options.locality;
        this.environment = options.environment;
        this.name = options.name;
        this.scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.transactionSpans = new TransactionSpans(this.scope);
        this.rows = this.scope.metric.counter("destack.db.rows", {
            unit: "{row}",
            attributes: STATEMENT_ATTRIBUTES,
        });
        this.durations = this.scope.metric.histogram("db.client.operation.duration", {
            unit: "s",
            attributes: STATEMENT_ATTRIBUTES,
        });
        this.retries = this.scope.metric.counter("destack.transaction.retries", {
            unit: "{retry}",
            attributes: { "db.namespace": "bounded" },
        });
        this.preparedQueries = new PreparedQueryCache(options.environment.telemetry);
        this.templates = new Cache({
            name: "template",
            capacity: TEMPLATE_BYTES,
            weigh: (key, template) =>
                Math.max(
                    key.length + template.text.length + template.parameters.length * 32,
                    TEMPLATE_ENTRY_FLOOR,
                ),
            telemetry: options.environment.telemetry,
        });
        this.declaredReplicas = new Set(options.replicated);
        this.#replicated = this.declaredReplicas;
        this.openChannel = openChannel;
        this.namespace = options.namespace;
        this.schema = options.schema;
        this.#dialect = options.dialect;
        this.log = options.log ?? "durable";
        this.triggers =
            options.dialect === "sqlite"
                ? this.log === "session"
                    ? "lazy"
                    : (options.triggers ?? "persistent")
                : "persistent";
        this.triggerLog =
            options.dialect === "sqlite" && this.triggers === "lazy"
                ? new SqliteTriggerLog(new Map(), options.namespace)
                : undefined;
        this.#isAnnouncing = options.announcer === "database";

        // watch commits on the log channel, then declare the tables
        this.commits = new CommitWatch(
            openChannel === undefined ? undefined : typedChannel(openChannel(LOG_TOPIC), Commit),
            this.unlogged,
            options.role,
            this.scope,
            options.name,
        );
        this.declare(tables);
    }

    /** The declared tables, in declaration order. */
    get tables(): readonly Table[] {
        return this.#list;
    }

    /** The tables each operation on each declared table changes, itself first, through cascades. */
    get cascades(): ReadonlyMap<WriteOperation, ReadonlyMap<string, readonly string[]>> {
        return this.#cascades;
    }

    /** The SQL names of the tables whose deletes can fire dependent triggers. */
    get dependent(): ReadonlySet<string> {
        return this.#dependent;
    }

    /** The tables with a full-text index, whose rows SQLite commits update, by SQL name. */
    get fullText(): ReadonlyMap<string, Table> {
        return this.#fullText;
    }

    /** The declared names of the tables and their columns, by SQL name. */
    get declared(): NameTable {
        return this.#declared;
    }

    /** The SQL names of the tables the database replicates, as declared and as applied. */
    get replicated(): ReadonlySet<string> {
        return this.#replicated;
    }

    /** Whether applied replica states have been read from the database on this connection. */
    get isAppliedRead(): boolean {
        return this.#isAppliedRead;
    }

    /** Read which tables the applied states replicate. */
    readApplied(states: readonly AppliedTable[]): void {
        // take the declared and applied replicas but the tables applied as their package declares them
        const replicas = states.filter((state) => state.isReplicated);
        const replicated = new Set([
            ...this.declaredReplicas,
            ...replicas.map((state) => state.table),
        ]);
        for (const state of states.filter((each) => !each.isReplicated)) {
            replicated.delete(state.table);
        }
        this.#replicated = replicated;
        this.#applied = new Set(states.map((state) => state.table));
        this.#isAppliedRead = true;
    }

    /** Record the tables a migration applied and dropped on this connection. */
    recordApplied(applied: readonly string[], dropped: readonly string[]): void {
        for (const name of applied) {
            this.#applied.add(name);
        }
        for (const name of dropped) {
            this.#applied.delete(name);
        }
    }

    /** Whether a table is applied in the database, after declareApplied has read its tables. */
    isApplied(table: Table): boolean {
        // refuse answering before declareApplied has read the database's applied tables
        if (!this.#isAppliedRead) {
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                "applied tables cannot be checked before declareApplied reads them",
            );
        }

        return this.#applied.has(table[TABLE].sqlName);
    }

    /** Declare tables the database stores, replacing earlier declarations of the same tables. */
    declare(tables: readonly Table[]): void {
        // take the tables of another declaration, at once nothing for the declared list itself
        if (tables === this.#list) {
            return;
        }
        const added = tables.filter((table) => !this.isDeclared(table));
        if (added.length === 0) {
            return;
        }
        for (const table of added) {
            this.#tables.set(table[TABLE].sqlName, table);
        }
        this.#derive();
        this.triggerLog?.add(triggerLogs(added));

        // list the tables without change triggers as unlogged
        for (const table of added) {
            if (table[TABLE].retention === "none") {
                this.unlogged.add(table[TABLE].sqlName);
            } else {
                this.unlogged.delete(table[TABLE].sqlName);
            }
        }

        // watch the declared tables, the database announcing the logged ones but append-only ones
        const announced = added.filter(
            (table) => table[TABLE].retention !== "none" && !table[TABLE].isAppendOnly,
        );
        this.commits.declare(
            [...this.declared.keys()],
            this.#isAnnouncing ? announced.map((table) => table[TABLE].sqlName) : [],
        );
    }

    /** Check whether a table is declared, by code or by an equal state for a described one. */
    isDeclared(table: Table): boolean {
        // compare the known table
        const { sqlName, state } = table[TABLE];
        const known = this.#tables.get(sqlName);
        if (known === undefined || known === table || state === undefined) {
            return known === table;
        }

        // compare the states of two described ones
        const { state: earlier } = known[TABLE];

        return earlier === undefined || canonicalize(earlier) === canonicalize(state);
    }

    /** Forget dropped tables by SQL name, with their cascades, triggers, searches and watches. */
    undeclare(tables: readonly string[]): void {
        // remove the declared ones among them
        const removed = tables.filter((table) => this.#tables.has(table));
        if (removed.length === 0) {
            return;
        }
        for (const table of removed) {
            this.#tables.delete(table);
            this.unlogged.delete(table);
        }

        // derive the rest again and stop watching the removed ones
        this.#derive();
        this.triggerLog?.remove(removed);
        this.commits.undeclare(removed);
    }

    /** Derive what writes to every declared table change, derive, search and name. */
    #derive(): void {
        // list the declared tables, then what writes to each change, derive, search and name
        this.#list = [...this.#tables.values()];
        const declared = this.tables;
        this.#cascades = listCascades(declared, this.#dialect);
        this.#dependent = new Set(
            declared
                .filter(
                    (table) =>
                        table[TABLE].state !== undefined ||
                        Table.dependents(table, declared).length > 0,
                )
                .map((table) => table[TABLE].sqlName),
        );
        this.#fullText = new Map(
            declared
                .filter((table) => table[TABLE].fullText !== undefined)
                .map((table) => [table[TABLE].sqlName, table]),
        );
        this.#declared = new Map(
            declared.map((table) => [
                table[TABLE].sqlName,
                {
                    name: table[TABLE].name,
                    columns: new Map(
                        table[TABLE].entries.map(([property, column]) => [
                            column.definition.name,
                            property,
                        ]),
                    ),
                },
            ]),
        );
    }

    /** List the tables an operation on some tables changes through triggers and actions. */
    cascade(tables: readonly string[], operation: WriteOperation): Set<string> {
        // add a declared table's cascade, and only an undeclared table
        const cascades = this.cascades.get(operation);
        const written = new Set<string>();
        for (const table of tables) {
            for (const changed of cascades?.get(table) ?? [table]) {
                written.add(changed);
            }
        }

        return written;
    }

    /** List the written tables with change triggers, in written order. */
    logged(written: ReadonlySet<string>): readonly string[] {
        return [...written].filter((table) => !this.unlogged.has(table));
    }

    /** Read the cached automatic projection of a table's columns. */
    projection(table: Table): Projection {
        let projection = this.#projections.get(table);
        if (projection === undefined) {
            projection = new Projection(table[TABLE].columns);
            this.#projections.set(table, projection);
        }

        return projection;
    }

    /** Read the cached telemetry attributes of a statement's operation and table. */
    statementAttributes(
        operation: string | undefined,
        table: string | undefined,
    ): StatementAttributes {
        // reuse the operation and table's static attribute record
        const key = `${operation ?? ""}\u0000${table ?? ""}`;
        let attributes = this.#statementAttributes.get(key);
        if (attributes === undefined) {
            attributes = {
                "db.system.name": this.#dialect,
                "db.namespace": this.name,
                ...(operation === undefined ? {} : { "db.operation.name": operation }),
                ...(table === undefined ? {} : { "db.collection.name": table }),
            };
            this.#statementAttributes.set(key, attributes);
        }

        return attributes;
    }

    /** Submit an operation. */
    run<Value>(operation: () => PromiseLike<Value>): Promise<Value> {
        // reject work once closing
        if (this.#closing) {
            throw DatabaseError.of(
                "CONNECTION_UNAVAILABLE",
                "the connection is unavailable: closing or closed",
            );
        }

        // track the operation
        const result = Promise.resolve().then(operation);
        const settled = result.then(
            () => {
                this.#pending.delete(settled);
            },
            () => {
                this.#pending.delete(settled);
            },
        );
        this.#pending.add(settled);

        return result;
    }

    /** Compact the log after a logged commit once its oldest windowed change left the window. */
    async compactIfDue(log: Log): Promise<void> {
        // leave a log not due, compacting or closing
        const at = this.clock.now();
        if (at <= this.#compactionDue || this.#isCompacting || this.#closing !== undefined) {
            return;
        }

        // compact, recording when it is due again, capturing a failure without failing the commit
        this.#isCompacting = true;
        try {
            this.#compactionDue = await log.compactIfDue(
                LOG_WINDOW_MILLISECONDS,
                this.#compactionDue,
                at,
            );
        } catch (error) {
            this.scope.captureException(error);
        } finally {
            this.#isCompacting = false;
        }
    }

    /** Run work after the connection's earlier serialized work, one at a time in arrival order. */
    serialize<Value>(work: () => Promise<Value>): Promise<Value> {
        const running = this.#serialized.then(work);
        this.#serialized = running.catch(() => undefined);

        return running;
    }

    /** Whether the connection is closing or closed, refusing new work. */
    get isClosing(): boolean {
        return this.#closing !== undefined;
    }

    /** Open the tracker of the database's live instances once. */
    tracker(): Tracker {
        this.#tracker ??= new Tracker(this.environment, this.openChannel?.(TRACKER_CHANNEL));

        return this.#tracker;
    }

    /** Aborts once the connection begins closing. */
    get closing(): AbortSignal {
        return this.#closed.signal;
    }

    /** Stop submissions, drain work, and close the client once, tracking each host wait. */
    close(operation: () => Promise<void>): Promise<void> {
        if (this.#closing === undefined) {
            this.#closed.abort(
                DatabaseError.of(
                    "CONNECTION_UNAVAILABLE",
                    "the connection is unavailable: closing or closed",
                ),
            );
            this.#closing = Promise.all(this.#pending)
                .then(() => this.#tracker?.close())
                .then(() => this.commits.stop())
                .then(operation);
        }

        return this.#closing;
    }
}

/** List the tables each operation on each table changes, itself first, through cascades. */
function listCascades(
    tables: readonly Table[],
    dialect: Dialect,
): ReadonlyMap<WriteOperation, ReadonlyMap<string, readonly string[]>> {
    // link each operation's write of a table to the writes its triggers and referential actions make
    const links = new Map<string, CascadeLink[]>();
    for (const link of tables.flatMap((table) => cascadeLinks(table, tables, dialect))) {
        for (const operation of link.operations) {
            const from = `${operation} ${link.written}`;
            links.set(from, [...(links.get(from) ?? []), link]);
        }
    }

    // close each table's writes of each operation over the links, keeping each table once
    const cascades = new Map<WriteOperation, ReadonlyMap<string, readonly string[]>>();
    for (const operation of WRITE_OPERATIONS) {
        const closed = new Map<string, readonly string[]>();
        for (const table of tables) {
            const name = table[TABLE].sqlName;
            const reached = new Set([`${operation} ${name}`]);
            for (const next of reached) {
                for (const link of links.get(next) ?? []) {
                    reached.add(`${link.operation} ${link.changed}`);
                }
            }
            const changed = [...reached].map((each) => each.slice(each.indexOf(" ") + 1));
            closed.set(name, [...new Set(changed)]);
        }
        cascades.set(operation, closed);
    }

    return cascades;
}

/** List a table's links from a write of one table to the write it makes in another. */
function cascadeLinks(table: Table, tables: readonly Table[], dialect: Dialect): CascadeLink[] {
    // delete the dependents a deletion deletes
    const definition = table[TABLE];
    const dependents = Table.dependents(table, tables)
        .filter((dependent) => dependent.onDelete === "cascade")
        .map((dependent): CascadeLink => ({
            written: definition.sqlName,
            operations: ["DELETE"],
            changed: dependent.from()[TABLE].sqlName,
            operation: "DELETE",
        }));

    // write the referencing rows a referenced table's deletes and updates write
    const references = definition.constraints(dialect).flatMap((constraint): CascadeLink[] => {
        if (constraint.kind !== "foreignKey") {
            return [];
        }
        const { onDelete, onUpdate } = constraint.actions;
        const deleting: CascadeLink[] =
            onDelete !== undefined && WRITING_ACTIONS.has(onDelete)
                ? [
                      {
                          written: constraint.references,
                          operations: ["DELETE"],
                          changed: definition.sqlName,
                          operation: onDelete === "cascade" ? "DELETE" : "UPDATE",
                      },
                  ]
                : [];
        const updating: CascadeLink[] =
            onUpdate !== undefined && WRITING_ACTIONS.has(onUpdate)
                ? [
                      {
                          written: constraint.references,
                          operations: ["UPDATE"],
                          changed: definition.sqlName,
                          operation: "UPDATE",
                      },
                  ]
                : [];

        return [...deleting, ...updating];
    });

    return [...dependents, ...references];
}

/** Require distinct SQL names across a database's tables and their indexes and keys. */
export function requireDistinct(tables: readonly Table[], dialect: Dialect): void {
    const relations = new Set<string>();
    for (const table of tables) {
        // refuse query aliases and repeated tables
        const definition = table[TABLE];
        if (definition.source !== undefined) {
            throw new TypeError(`query aliases cannot declare SQL tables: '${definition.name}'`);
        } else if (relations.has(definition.sqlName)) {
            throw new TypeError(`duplicate SQL table: '${definition.sqlName}'`);
        }
        relations.add(definition.sqlName);
    }

    // refuse names shared by tables, indexes and keys
    for (const table of tables) {
        for (const constraint of table[TABLE].constraints(dialect)) {
            const isRelation = ["index", "unique"].includes(constraint.kind);
            if (constraint.name === undefined || !isRelation) {
                continue;
            }
            const name = qualify(table[TABLE].package, constraint.name);
            if (relations.has(name)) {
                throw new TypeError(`duplicate SQL relation name: '${name}'`);
            }
            relations.add(name);
        }
    }
}

/** List each logged table's change description, by SQL name. */
function triggerLogs(
    tables: readonly Table[],
    options: Pick<MigrateOptions, "local" | "states"> = {},
): Map<string, ChangeDescription> {
    // collect declared, local and stored tables
    const logs = new Map<string, ChangeDescription>();
    for (const table of [...tables, ...(options.local ?? [])]) {
        if (table[TABLE].storage !== "table") {
            continue;
        }
        const log = describeLog(table);
        if (log !== undefined) {
            logs.set(table[TABLE].sqlName, log);
        }
    }
    for (const state of (options.states ?? []).flat()) {
        if (state.log !== undefined) {
            logs.set(state.table.name, state.log);
        }
    }

    return logs;
}

/** Plan nothing in a dialect, as a stamped or copied migration does. */
function emptyPlan(dialect: Dialect): TablePlan {
    return {
        steps: [],
        dialect,
        before: [],
        after: [],
        released: [],
        restored: [],
        logStarts: [],
        state: [],
        dropped: [],
        isEmpty: true,
        isAdding: true,
    };
}

/** Encode values in sorted order. */
function sorted(values: readonly unknown[]): string[] {
    return values.map((value) => JSON.stringify(value)).toSorted();
}
