import { ObjectConnection } from "@destack/object/client";
import { testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { CommandCache } from "./cache.ts";

/** A machine that never answers. */
const MACHINE_URL = "http://machine.example.test";

test("close the open connections and those that open later", async () => {
    // open one connection, and start another that opens after the cache closed
    const environment = testSimulation().environment("caller");
    const cache = new CommandCache();
    const consent = { elevate: () => Promise.reject(new Error("nobody confirms")) };
    const connect = () => ObjectConnection.open({ url: MACHINE_URL, environment });
    const open = await cache.connection("open", consent, async () => connect());
    const opening = Promise.withResolvers<ObjectConnection>();
    const late = cache.connection("late", consent, () => opening.promise);

    // close the cache, then let the other open
    cache.close("the machine stopped");
    opening.resolve(connect());

    // refuse both for the reason of the close
    const refusals = await Promise.all(
        [open, await late].map((connection) =>
            connection.store.describe({}).then(
                () => "answered",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            ),
        ),
    );
    const refusal = "connection is unavailable: closed as 'the machine stopped'";
    expect(refusals).toEqual([refusal, refusal]);
});
