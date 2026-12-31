import { expect, refusal, testOn } from "@destack/test";
import type { Session, SessionTransaction } from "../database/session.ts";
import { openTables } from "../test/open.ts";

/** Test against PostgreSQL alone, as the file tests its own connector or host. */
const onPostgresql = testOn("postgresql");

/** A read-write transaction at PostgreSQL's default isolation. */
const WRITE: SessionTransaction = { isolationLevel: "read committed", isReadOnly: false };

/** Open the session of an empty test database, closed after the test. */
async function openSession(): Promise<Session> {
    const { database } = await openTables([], { isMigrated: false });

    return database.driver.session;
}

onPostgresql("refuse a nested transaction beside an open sibling", async () => {
    // open two nested transactions at once
    const session = await openSession();
    const held = Promise.withResolvers<void>();
    const siblings = await refusal(
        session.transaction(
            (parent) =>
                Promise.all([
                    parent.transaction(() => held.promise, WRITE),
                    parent.transaction(async () => undefined, WRITE).finally(() => held.resolve()),
                ]),
            WRITE,
        ),
    );
    expect(siblings).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "nested transaction is invalid: began while its sibling is open, so run them in turn",
    ]);
});

onPostgresql(
    "refuse a transaction the server rolled back at its commit, after its work caught a failed statement",
    async () => {
        // fail a statement, catch it, and return as if the transaction succeeded
        const session = await openSession();
        const committed = await refusal(
            session.transaction(async (transaction) => {
                await transaction.run("SELECT 1 / 0", []).catch(() => undefined);

                return "done";
            }, WRITE),
        );
        expect(committed).toEqual([
            "INTERNAL_SERVER_ERROR",
            "QUERY_BROKEN",
            "the transaction rolled back at its commit, after a statement in it failed",
        ]);
    },
);
