import { eq } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import type { ObjectReconciliation, ObjectServer } from "@destack/object";
import { ConnectionError } from "../error/error.ts";
import { Connection, connection } from "../object/connection.ts";
import { loan } from "../object/loan.ts";
import { receiver } from "../object/receiver.ts";
import { type ConnectionCredential, Runner } from "./token.ts";

/** How long a report is sent again, after which the borrower lists on its own. */
const RETRY_MILLISECONDS = 10 * 60_000;

/** The statuses of a receiver that no longer exists (RFC 9110 15.5.5, 15.5.11). */
const GONE: ReadonlySet<number> = new Set([404, 410]);

/** Serve receivers: each gets the reports of its loan's account. */
export function receiverServer(tokens: ConnectionCredential): ObjectServer<typeof receiver> {
    return {
        controllers: [
            {
                name: "report",
                when: { reportedAt: { isNotNull: true } },
                reconcile: (reconciliation) => report(reconciliation, tokens),
            },
            {
                // report a sign-in that works again
                name: "announce",
                by: ["id"],
                for: { table: connection.table, column: "id" },
                reads: [
                    {
                        table: connection.table,
                        fields: ["conditions"],
                        on: { id: "id" },
                        isObserving: true,
                    },
                ],
                keys: "changed",
                reconcile: announce,
            },
        ],
    };
}

/** Mark the receivers stored until the sign-in of an authorized connection. */
async function announce({ key, store }: ObjectReconciliation<typeof receiver>): Promise<void> {
    // find the connection, skipping the key of a receiver
    if (!connection.identifies(key)) {
        return;
    }
    const runner = Runner.of(store);
    const id = connection.identifier(key);
    const row = await runner.read(connection.table).findFirst({ where: { id } });
    const authorized = row && Connection.authorization(row);
    if (authorized?.status !== "true") {
        return;
    }

    // mark them once for each sign-in
    const marks = await markReceivers(runner, id, runner.now, authorized.changedAt);
    if (marks.length > 0) {
        await runner.mutate(runner.self, marks);
    }
}

/** Mark the receivers of the loans of a connection for a report, those stored until a time. */
export async function markReceivers(
    view: Pick<Snapshot, "read">,
    id: Connection["id"],
    reportedAt: number,
    until = Infinity,
) {
    // read the receivers of the loans
    const loans = await view.read(loan.table).findMany({ where: { parent: { id } } });
    const ids = loans.map((each) => each.id);
    const receivers = await view.read(receiver.table).findMany({
        where: { parent: { id: { in: ids } } },
    });

    // mark each one stored until the time
    return receivers
        .filter(({ updatedAt }) => updatedAt <= until)
        .map((row) => receiver.call("update", { ...receiver.target(row), reportedAt }));
}

/** Send each report to the borrower, which then reads the account itself. */
async function report(
    { rows, store, database, now: at }: ObjectReconciliation<typeof receiver>,
    tokens: ConnectionCredential,
) {
    const runner = Runner.of(store);
    for (const { id } of rows) {
        // read the receiver with its token
        const [row] = await database.select().from(receiver.table).where(eq(receiver.table.id, id));
        if (row === undefined || row.reportedAt === null) {
            continue;
        }

        // send the report, and try again for a while
        const url = new URL(row.url);
        const sent = `${row.id}-${row.reportedAt}`;
        const isRetried = at - row.reportedAt < RETRY_MILLISECONDS;
        const status = await tokens.send(url, row.token, sent).catch((error: unknown) => {
            if (isRetried || !ConnectionError.is(error, "SERVER_UNREACHABLE")) {
                throw error;
            }

            return null;
        });
        const isSent = status !== null && status >= 200 && status < 300;
        const isGone = status !== null && GONE.has(status);
        if (isRetried && !isSent && !isGone) {
            throw ConnectionError.of(
                "SERVER_UNREACHABLE",
                `could not report to '${url.host}': answered ${status}`,
            );
        }

        // clear it unless another one came, and forget a receiver that is gone
        const current = await runner.read(receiver.table).findFirst({ where: { id } });
        if (current !== undefined && current.reportedAt === row.reportedAt) {
            const found = receiver.target(current);
            await runner.mutate(runner.self, [
                isGone
                    ? receiver.call("delete", found)
                    : receiver.call("update", { ...found, reportedAt: null }),
            ]);
        }
    }
}
