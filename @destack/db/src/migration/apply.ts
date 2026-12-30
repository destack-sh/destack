import { fromJsonSchema, present, schema, Uuid } from "@destack/schema";
import { insertEpoch } from "../log/schema.ts";
import { placed, sql } from "../sql/index.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { DatabaseError } from "../error/error.ts";
import { FullTextIndex } from "../search/fulltext.ts";
import {
    localName,
    readTables,
    readTimes,
    requireScope,
    type TableState,
    writeState,
} from "./state.ts";
import { STATE } from "../log/format.ts";
import { literal, quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { DatabasePlan, TableStep } from "./plan.ts";

/** Apply a plan in one transaction and record its state, refusing a stale plan or another owner. */
export async function applyPlan(
    database: DatabaseConnection,
    plan: DatabasePlan,
    manager: string,
    scope: string,
): Promise<void> {
    // refuse a moved empty plan or another owner's log, then skip it
    if (plan.steps.length === 0 && plan.before.length === 0 && plan.after.length === 0) {
        await requireCurrent(database, plan, manager);
        requireScope(scope, await database.log.scope());
        return;
    }

    // serialise appliers, defer foreign keys and the triggers, and start the log at a drawn epoch
    const lock =
        plan.dialect === "postgresql"
            ? `SELECT pg_advisory_xact_lock(hashtextextended(${literal(STATE)}, 0))`
            : "PRAGMA defer_foreign_keys = ON";
    const { environment, namespace } = database.state;
    const changes = [
        ...plan.before,
        ...plan.steps.filter((step) => step.phase === "tables").flatMap((step) => step.statements),
        ...plan.after,
        insertEpoch(Uuid.v7(environment), scope, namespace),
    ];

    // apply every phase and record the state, checking the references after SQLite rebuilt tables
    const isRebuilt =
        plan.dialect === "sqlite" && plan.steps.some((step) => step.action === "replace");
    const appliedAt = database.state.clock.now();
    await applySteps(database, plan, { manager, scope }, { lock, changes }, appliedAt, isRebuilt);
}

/** Refuse a plan whose tables applied again since it was planned. */
async function requireCurrent(
    database: DatabaseConnection,
    plan: DatabasePlan,
    manager: string,
): Promise<void> {
    // read the applied times, checking for the state table when the plan read none
    const read = Object.entries(plan.appliedAt);
    const isStated =
        read.length > 0 ||
        (await readTables(database)).includes(relation(STATE, database.state.namespace));
    const times = isStated ? await readTimes(database) : [];

    // compare the tables' applied times with the plan's
    const names = new Set([
        ...read.map(([table]) => table),
        ...plan.state.flatMap(({ state }) =>
            state.moved?.table === undefined
                ? [state.table.name]
                : [state.table.name, state.moved.table],
        ),
    ]);
    const current = times.filter((time) => time.manager === manager || names.has(time.table));
    const isMoved =
        current.length !== read.length ||
        current.some((time) => plan.appliedAt[time.table] !== time.appliedAt);
    if (isMoved) {
        throw DatabaseError.of(
            "PLAN_CONFLICT",
            `cannot apply the plan of '${manager}': its tables were applied again since it was planned`,
        );
    }
}

/** Apply a plan's phases and record its state. */
async function applySteps(
    database: DatabaseConnection,
    plan: DatabasePlan,
    { manager, scope }: { readonly manager: string; readonly scope: string },
    script: { readonly lock: string; readonly changes: readonly string[] },
    appliedAt: number,
    isRebuilt: boolean,
): Promise<void> {
    // announce the tables whose rows the steps convert or rebuild
    const written = new Set(
        plan.steps.flatMap((step) => [
            ...(step.checked === undefined ? [] : [step.checked.table]),
            ...(step.rebuild === undefined ? [] : [step.rebuild.table.name]),
        ]),
    );
    const { triggerLog, namespace } = database.state;
    const savedTriggers = triggerLog?.snapshot();
    try {
        await database.transaction(async (transaction) => {
            // restore trigger state at the start of each retry attempt, then serialise appliers
            if (savedTriggers !== undefined) {
                triggerLog?.restore(savedTriggers);
            }
            await transaction.driver.session.run(script.lock, []);
            await requireCurrent(transaction, plan, manager);

            // delete the dependents of dropped tables while the triggers still log them
            const deletions = plan.steps.filter((step) => step.phase === "deletion");
            await runStatements(
                transaction,
                deletions.flatMap((step) => step.statements),
                manager,
                new Set(
                    deletions.flatMap(({ emptied }) =>
                        emptied === undefined ? [] : [localName(emptied, namespace)],
                    ),
                ),
            );

            // drop installed TEMP log triggers for tables whose schema is changing
            const changed = [
                ...plan.dropped,
                ...plan.state.flatMap(({ state }) =>
                    state.moved?.table === undefined
                        ? [state.table.name]
                        : [state.table.name, state.moved.table],
                ),
            ].map((name) => localName(name, namespace));
            const tableChanges = [
                ...(triggerLog === undefined ? [] : triggerLog.drop(changed)),
                ...script.changes,
            ];
            const planLogs =
                triggerLog === undefined
                    ? undefined
                    : new Map(
                          plan.state.flatMap(({ state }) =>
                              state.log === undefined
                                  ? []
                                  : [[localName(state.table.name, namespace), state.log] as const],
                          ),
                      );

            // convert rows after the triggers, then contract the tables, installing a rebuilt table's triggers again
            const pending = [
                ...plan.steps
                    .filter((each) => each.phase === "rows")
                    .flatMap((step) => step.statements),
                ...plan.released,
                ...plan.steps
                    .filter((each) => each.phase === "contract")
                    .flatMap((step) => step.statements),
                ...plan.restored,
            ];
            const recorded = plan.state.map((each) =>
                writeState(each, manager, appliedAt, database.state.namespace),
            );

            // combine table changes and recorded state into one script when no row conversion follows
            if (pending.length === 0) {
                await runStatements(
                    transaction,
                    [...tableChanges, ...recorded],
                    manager,
                    new Set(),
                );
                for (const table of written) {
                    transaction.driver.transaction?.scripted.add(table);
                }
                if (planLogs !== undefined) {
                    triggerLog?.add(planLogs, true);
                }
                transaction.state.logging = "unknown";
                requireScope(scope, await transaction.log.scope());
            }
            // run table changes first, check the log owner, then convert rows and record state
            else {
                await runStatements(transaction, tableChanges, manager, new Set());
                if (planLogs !== undefined) {
                    triggerLog?.add(planLogs, true);
                }
                transaction.state.logging = "unknown";
                requireScope(scope, await transaction.log.scope());
                await runStatements(transaction, [...pending, ...recorded], manager, written);
                if (isRebuilt && planLogs !== undefined) {
                    triggerLog?.add(planLogs, true);
                }
            }

            // fill the new full-text indexes of SQLite with the converted rows' tokens
            for (const step of plan.steps) {
                if (step.indexed !== undefined) {
                    await FullTextIndex.fill(transaction.driver.session, step.indexed);
                }
            }

            // require every converted value to pass its column's schema, since reads trust stored values
            for (const step of plan.steps) {
                if (step.checked !== undefined) {
                    await requireValid(
                        transaction,
                        step.checked,
                        plan.state.map(({ state }) => state),
                        plan.dialect,
                    );
                }
            }

            // require valid references after a rebuild
            if (isRebuilt) {
                const violations = await transaction.execute(
                    sql`PRAGMA foreign_key_check`,
                    schema.looseObject({ table: schema.string() }),
                );
                if (violations.length > 0) {
                    const tables = [...new Set(violations.map((row) => row.table))].join(", ");
                    throw DatabaseError.of(
                        "MIGRATION_BROKEN",
                        `migration leaves foreign key violations in '${tables}'`,
                    );
                }
            }
        });
    } catch (error) {
        // restore the pre-migration trigger state on rollback
        if (savedTriggers !== undefined) {
            triggerLog?.restore(savedTriggers);
        }
        throw error;
    }
}

/** Run a manager's statements in order as one script, reporting the one that fails. */
async function runStatements(
    database: DatabaseConnection,
    statements: readonly string[],
    manager: string,
    written: ReadonlySet<string>,
): Promise<void> {
    // run nothing without statements
    if (statements.length === 0) {
        return;
    }

    // run them in one round trip, in a savepoint a failure rolls back
    const script = statements.map((statement) => `${statement};`).join("\n");
    const failure = await database
        .transaction(async (nested) => {
            await nested.executeScript(script, written);
        })
        .then(
            () => undefined,
            (error: unknown) => ({ error }),
        );
    if (failure === undefined) {
        return;
    }

    // run them again one at a time to find the statement that fails
    for (const statement of statements) {
        // wrap the failure in a migration error with the statement's first line
        try {
            await database.executeScript(`${statement};`, written);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause);
            const [line] = statement.split("\n");
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                `migration of '${manager}' failed at '${line}': ${message}`,
                { cause },
            );
        }
    }

    // fail with the script's failure when every statement ran alone
    const message = failure.error instanceof Error ? failure.error.message : String(failure.error);
    throw DatabaseError.of(
        "MIGRATION_BROKEN",
        `migration of '${manager}' failed as one script: ${message}`,
        { cause: failure.error },
    );
}

/** Require a table's stored JSON values to pass their schemas, or empty a reloaded table. */
async function requireValid(
    database: DatabaseConnection,
    checked: NonNullable<TableStep["checked"]>,
    states: readonly TableState[],
    dialect: Dialect,
): Promise<void> {
    // find the checked JSON columns in the state the plan records
    const state = present(
        states.find((entry) => entry.table.name === checked.table),
        `the state of ${checked.table}`,
    );
    const columns = state.table.columns.filter(
        (column) => column.kind === "json" && checked.columns.includes(column.name),
    );

    // parse each column's stored values by its schema
    const table = placed(checked.table, database.state);
    for (const { name, value: valueSchema, nullable } of columns) {
        const validator = fromJsonSchema(valueSchema);
        const rows = await database.execute(
            sql.raw(`SELECT ${quote(name)} AS value FROM ${table}`),
            schema.object({ value: schema.unknown() }),
        );
        for (const { value } of rows) {
            const json: unknown =
                dialect === "sqlite" && typeof value === "string" ? JSON.parse(value) : value;
            const parsed = json === null && nullable ? undefined : validator.safeParse(json);
            if (parsed?.success !== false) {
                continue;
            }

            // delete the rows that load again
            if (checked.isReloaded) {
                await database.log.asReplica(
                    async () => await database.run(sql.raw(`DELETE FROM ${table}`)),
                );

                return;
            }

            // refuse any other invalid value
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                `'${checked.table}.${name}' has a value its new schema rejects: '${schema.prettifyError(parsed.error)}'`,
                { cause: parsed.error },
            );
        }
    }
}
