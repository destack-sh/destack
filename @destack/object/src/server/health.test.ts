import { testSimulation } from "../test/world.ts";
import { expect, refusal, test } from "@destack/test";
import { present } from "@destack/schema";
import { createClient } from "../client/index.ts";
import { health } from "../health/index.ts";
import { Health } from "./health.ts";
import { implementHealth, RequestHandler } from "./index.ts";
import { CallError } from "../error/index.ts";
import { fixturePackage } from "../test/fixture.ts";

test("stream health changes", async () => {
    const world = testSimulation().environment("test");
    // serve the health procedures
    const readiness = new Health("notes", world.telemetry);
    const handler = new RequestHandler<{ caller: string; request: Request }>(
        {
            health: implementHealth(readiness),
        },
        {
            package: fixturePackage,
            environment: world,
            health: readiness,
            authorize: async ({ request: state }) => {
                if (state.caller !== "alice") {
                    throw CallError.http("UNAUTHORIZED", { message: "unknown caller" });
                }
            },
        },
    );

    // connect a client
    const client = createClient(
        { router: { health } },
        {
            url: "https://test.local",
            fetch: async (request) => {
                const result = await handler.handle(request, {
                    context: { caller: "alice", request },
                });

                return result.matched ? result.response : new Response(null, { status: 404 });
            },
        },
        world,
    );

    // read the initial state
    expect(await client.health.check()).toEqual({
        name: "notes",
        status: "starting",
        reason: "the server has not started yet",
    });
    const stream = await client.health.watch();
    expect(await stream.next()).toEqual({
        done: false,
        value: { name: "notes", status: "starting", reason: "the server has not started yet" },
    });

    // observe a change
    readiness.set("up", "the notes are open");
    expect(await stream.next()).toEqual({
        done: false,
        value: { name: "notes", status: "up", reason: "the notes are open" },
    });

    // deliver the final state
    readiness.set("stopped", "the notes closed");
    expect(await stream.next()).toEqual({
        done: false,
        value: { name: "notes", status: "stopped", reason: "the notes closed" },
    });
    expect(await stream.next()).toEqual({ done: true, value: undefined });
});

test("wait for serving", async () => {
    // wait on a server that serves, and on one that fails before serving
    const world = testSimulation().environment("test");
    const serving = new Health("notes", world.telemetry);
    const failing = new Health("files", world.telemetry);
    const served = serving.waitUp();
    const refused = refusal(failing.waitUp());
    serving.set("up", "the notes are open");
    failing.set("down", "the files' database is missing");

    // settle the first, and refuse the second with its status and reason, as its readiness probe does
    const probe = failing.probe(new Request("https://test.local/readyz"));
    expect({
        served: await served,
        refused: await refused,
        probe: [probe?.status, await probe?.text()],
    }).toEqual({
        served: undefined,
        refused: [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            "server 'files' is unavailable: down: the files' database is missing",
        ],
        probe: [503, "down: the files' database is missing\n"],
    });
});

test("answer readiness probes with their waits", () => {
    // probe a server still starting, one draining, one stopped and one that is down
    const world = testSimulation().environment("test");
    const starting = new Health("notes", world.telemetry);
    const draining = new Health("tasks", world.telemetry);
    const down = new Health("files", world.telemetry);
    const stopped = new Health("pages", world.telemetry);
    starting.set("starting", "the notes open");
    draining.set("draining", "it drains its spaces");
    down.set("down", "the files' database is missing");
    stopped.set("stopped", "it stopped serving");

    // ask each to retry: later, at once, later, never
    expect([answer(starting), answer(draining), answer(stopped), answer(down)]).toEqual([
        [503, "1"],
        [503, "0"],
        [503, "1"],
        [503, null],
    ]);
});

test("poll a server until it is up", async () => {
    // refuse the connection, then answer as starting, then as up
    const world = testSimulation().environment("test");
    const readiness = new Health("notes", world.telemetry);
    readiness.set("starting", "the notes open");
    const refused = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    let sent = 0;
    const send = async () => {
        sent += 1;
        if (sent === 1) {
            throw refused;
        } else if (sent === 3) {
            readiness.set("up", "the notes are open");
        }

        return present(readiness.probe(new Request("https://test.local/readyz")), "the probe");
    };

    // poll past both pauses of a second, and stop at a deadline before the first pause ends
    let now = 0;
    const clock = {
        now: () => now,
        sleep: async (milliseconds: number) => void (now += milliseconds),
    };
    const polled = await Health.poll(send, clock, 5000);
    sent = 0;
    const late = await Health.poll(send, clock, now + 500);
    expect({ polled, late, now }).toEqual({
        polled: { status: "up", reason: "ok" },
        late: { status: "starting", reason: "the server does not listen yet" },
        now: 2000,
    });
});

test("refuse an answer that is no probe's", async () => {
    // answer as a router that knows no probe does
    const clock = { now: () => 0, sleep: async () => undefined };
    const polled = Health.poll(
        async () => new Response('{"code":"NOT_FOUND"}', { status: 404 }),
        clock,
        1000,
    );

    await expect(polled).rejects.toThrow(
        new TypeError(`probe answer is invalid: status 404 with '{"code":"NOT_FOUND"}'`),
    );
});

/** Probe a server's readiness, as its status and its Retry-After. */
function answer(readiness: Health) {
    const answered = readiness.probe(new Request("https://test.local/readyz"));

    return [answered?.status, answered?.headers.get("retry-after")];
}
