import type { TriggerSet } from "../migration/trigger.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { createEpochOnly, type LogDialect, type LogDurability } from "./schema.ts";
import { sqliteLog } from "../sqlite/log.ts";
import { postgresLog } from "../postgres/log.ts";

/** The log of each dialect. */
const LOGS: Readonly<Record<Dialect, LogDialect>> = { sqlite: sqliteLog, postgresql: postgresLog };

/** Create the log's tables and functions once within the database's namespace. */
export function createLog(
    dialect: Dialect,
    namespace?: string,
    log: LogDurability = "durable",
): readonly string[] {
    if (dialect === "sqlite" && log === "session") {
        return [createEpochOnly(namespace)];
    }

    return LOGS[dialect].create(namespace);
}

/** Read the key of a dialect's change triggers. */
export function logTriggerKey(dialect: Dialect): number {
    return LOGS[dialect].triggerCacheKey;
}

/** The change triggers of a logged table on its relation, recording changes under its SQL name. */
export const logTriggers: TriggerSet = {
    install: (state, dialect, namespace) =>
        state.log ? LOGS[dialect].install(state.table.name, state.log, namespace) : [],
    remove: (state, dialect) => (state.log ? LOGS[dialect].remove(state.table.name) : []),
    tables: () => [],
};
