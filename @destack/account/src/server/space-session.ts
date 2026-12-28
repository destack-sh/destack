import type { ObjectReconciliation, ObjectServer } from "@destack/object";
import { present } from "@destack/schema";
import { factor } from "../object/factor.ts";
import { session } from "../object/session.ts";
import { SpaceSession, spaceSession } from "../object/space-session.ts";
import { user } from "../object/user.ts";

/** Serve sessions at spaces. */
export const spaceSessionServer: ObjectServer<typeof spaceSession> = {
    controllers: [
        {
            name: "renew",
            when: { revokedAt: { isNull: true } },
            reads: [
                { table: user.table, fields: ["email", "emailVerified"], on: { scope: "id" } },
                {
                    table: session.table,
                    fields: ["authenticatedAt", "authenticationMethod", "expiresAt"],
                    on: { sessionId: "id" },
                },
                { table: factor.table, fields: ["kind"], on: { scope: "scope" } },
            ],
            reconcile: renew,
        },
    ],
};

/** Renew sessions at spaces whose person changed their address or factors, or signed in again. */
async function renew({
    rows,
    database,
    mutate,
}: ObjectReconciliation<typeof spaceSession>): Promise<void> {
    // read what each follows now
    const reader = database.snapshot();
    const renewed = await Promise.all(
        rows.map(async (row) => {
            const renewal = await SpaceSession.renewal(
                reader,
                user.identifier(row.scope),
                row.session === null
                    ? present(row.client, `the client of '${row.id}'`).id
                    : row.session.id,
            );

            return SpaceSession.renew(row, renewal);
        }),
    );

    // write the changed ones
    await mutate(renewed.flat());
}
