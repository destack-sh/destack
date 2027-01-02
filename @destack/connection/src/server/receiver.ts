import { eq } from "@destack/db";
import type { ObjectReconciliation, ObjectServer } from "@destack/object";
import { ConnectionError } from "../error/error.ts";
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
        ],
    };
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
