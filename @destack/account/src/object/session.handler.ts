import { schema } from "@destack/schema";
import { defineHandler, type MethodCall } from "@destack/object";
import { AccessContext, Caller } from "@destack/access";
import type { Table } from "@destack/db";
import { Revocation } from "../credential/revocation.ts";
import { session, Session } from "./session.ts";
import { SpaceSession } from "./space-session.ts";

/** Revoke, link and approve sessions. */
export default defineHandler(session, {
    revoke: async (call) => {
        // withdraw the target now, refusing one withdrawn before
        Revocation.requireUnrevoked(call.target, call.object.name);
        const revoked = await call.update({ revokedAt: call.now });

        // end the sessions at spaces it opened
        await SpaceSession.revoke(call, { session: { id: call.target.id } });

        // revoke the grants its person gave for this sign-in alone, as the person
        const reader = { read: <Read extends Table>(table: Read) => call.read(table) };
        const calls = await Session.grantRevocations(reader, call.target.id);
        if (calls.length > 0) {
            const person = call.target.user;
            await call.mutate(AccessContext.of(Caller.of(person), call.now), calls);
        }

        return revoked;
    },
    revokeOthers: async (call) => {
        await revokeOthers(call, call.target.id);

        return call.target;
    },
    link: async (call, next) => {
        // refuse linking a revoked session
        Revocation.requireUnrevoked(call.target, call.object.name);

        return next();
    },
});

/** End every active session of the target's user but the target. */
async function revokeOthers(context: MethodCall, current: Session["id"]): Promise<void> {
    // read the other active sessions
    const others = await context.read(session).findMany({
        where: {
            scope: schema.identifier("user").parse(context.scope),
            id: { ne: current },
            revokedAt: { isNull: true },
        },
    });

    // revoke them in one mutation
    await context.mutate(
        context.caller,
        others.map((other) => session.call("revoke", session.target(other))),
    );
}
