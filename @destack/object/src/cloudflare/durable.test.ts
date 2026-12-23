import { testSimulation } from "../test/index.ts";
import { expect, test } from "@destack/test";
import { HttpHandler } from "@destack/environment";
import { DurableObjectWorkload } from "./durable.ts";

test("start on alarm and serve", async () => {
    // record the object's alarm and its events in order
    const events: string[] = [];
    const storage = {
        setAlarm: async (at: number) => {
            events.push(`alarm at ${at}`);
        },
        deleteAlarm: async () => {
            events.push("alarm deleted");
        },
    };
    const started = Promise.withResolvers<void>();
    const deadlines: number[] = [];
    const environment = testSimulation().environment("test");
    const { clock } = environment;

    // start a workload that sets the alarm and serves once the start settles
    const object = new DurableObjectWorkload(
        {
            storage,
            blockConcurrencyWhile: async (closure) => {
                events.push("blocked");
                const value = await closure();
                events.push("unblocked");

                return value;
            },
            acceptWebSocket: () => {
                throw new TypeError("the test workload accepts no WebSocket");
            },
            getTags: () => [],
        },
        async (alarm) => {
            await alarm.setAlarm(1000);
            await started.promise;

            return {
                fetch: async (request) => new Response(new URL(request.url).pathname),
                alarm: async (deadline) => {
                    events.push("alarm");
                    deadlines.push(deadline);
                },
            };
        },
        { ...environment, handler: new HttpHandler(environment.telemetry) },
    );

    // delay the first request until the start settles before serving it and an alarm
    const answering = object.fetch(new Request("https://object.test/served"));
    events.push("requested");
    started.resolve();
    const answer = await answering;
    await object.alarm();
    const at = clock.now();

    // bound the alarm ten minutes after it rang
    const [deadline] = deadlines;
    expect({
        text: await answer.text(),
        events,
        deadline,
    }).toEqual({
        text: "/served",
        events: ["blocked", "alarm at 1000", "requested", "unblocked", "alarm"],
        deadline: at + 600_000,
    });
});
