import { schema } from "@destack/schema";
import { defineHandler, type MethodCall } from "@destack/object";
import { AccessContext, Caller } from "@destack/access";
import type { Table } from "@destack/db";
import { Revocation } from "../credential/revocation.ts";
import { client, DEVICE_CLIENT_KINDS } from "./client.ts";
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

        // sign a phone out with its web view, whose client would open the next session
        const { client: linked } = call.target;
        const phone =
            linked === null
                ? undefined
                : await call.read(client).findFirst({
                      where: {
                          id: client.identifier(linked.id),
                          kind: "mobile",
                          revokedAt: { isNull: true },
                      },
                  });
        if (phone !== undefined) {
            await call.mutate(call.caller, [client.call("revoke", client.target(phone))]);
        }

        return revoked;
    },
    revokeOthers: async (call) => {
        await revokeOthers(call, call.target);

        return call.target;
    },
    link: async (call, next) => {
        // refuse linking a revoked session
        Revocation.requireUnrevoked(call.target, call.object.name);

        return next();
    },
});

/** End every active session and device client of the target's user but the target's own. */
async function revokeOthers(context: MethodCall, current: Session): Promise<void> {
    // read the other device clients, whose revocation ends their sessions
    const scope = schema.identifier("user").parse(context.scope);
    const clients = await context.read(client).findMany({
        where: { scope, kind: { in: DEVICE_CLIENT_KINDS }, revokedAt: { isNull: true } },
    });
    const devices = clients.filter((each) => each.id !== current.client?.id);
    const ending = new Set(devices.map((each) => each.id));

    // read the other active sessions
    const sessions = await context.read(session).findMany({
        where: { scope, id: { ne: current.id }, revokedAt: { isNull: true } },
    });
    const others = sessions.filter(
        (each) => each.client === null || !ending.has(client.identifier(each.client.id)),
    );

    // revoke them in one mutation
    await context.mutate(context.caller, [
        ...devices.map((each) => client.call("revoke", client.target(each))),
        ...others.map((each) => session.call("revoke", session.target(each))),
    ]);
}
