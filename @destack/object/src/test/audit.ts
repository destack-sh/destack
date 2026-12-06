import { Change, type RowImage } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { CallEvent, call } from "../index.ts";

/** Read the ended calls a database records in append order. */
export async function auditedCalls(database: DatabaseConnection): Promise<CallEvent[]> {
    // read the latest image of each call event
    const table = call.eventKind().table;
    const latest = new Map<unknown, RowImage<typeof table>>();
    let page = await database.log.read({ tables: [table], after: 0 });
    for (;;) {
        for (const change of page.changes) {
            latest.set(change.key["id"], Change.image(change));
        }
        if (page.isLast) {
            break;
        }
        page = await database.log.read({ tables: [table], after: page.sequence });
    }

    // take the ended calls
    return [...latest.values()]
        .filter((row) => row["outcome"] !== null)
        .map((row) => CallEvent.parse(row["data"]));
}

/** Read the methods a database's audited calls ran, a failed one with its error code. */
export async function auditedActions(
    database: DatabaseConnection,
    actor: "caller" | "component",
): Promise<string[]> {
    const calls = await auditedCalls(database);

    return calls
        .filter(
            (ended) =>
                (ended.execution.context.component !== undefined) === (actor === "component"),
        )
        .map((ended) => {
            const outcome = ended.execution.outcome;

            return outcome.kind !== "success"
                ? `${ended.method} ${outcome.error.code}`
                : ended.method;
        });
}
