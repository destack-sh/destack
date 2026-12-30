import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { SocketProbe } from "./probe.ts";

/** How often the probes check their socket, in milliseconds. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** Probe a socket from its opening, recording each ping and the loss with their times. */
function probeSocket() {
    // record what the probe does at which time
    const simulation = testSimulation();
    const { clock } = simulation.environment("device");
    const startedAt = clock.now();
    const closing = new AbortController();
    const events: (readonly [string, number])[] = [];
    const record = (event: string) => events.push([event, clock.now() - startedAt]);
    const probe = new SocketProbe({
        clock,
        heartbeat: HEARTBEAT_MILLISECONDS,
        ping: () => record("ping"),
        lose: (reason) => {
            record(reason);
            closing.abort();
        },
        closing: closing.signal,
    });

    // stop with the test
    const run = probe.run();
    const stop = async () => {
        closing.abort();
        await run;
        await simulation[Symbol.asyncDispose]();
    };

    return { simulation, clock, probe, events, stop };
}

test("lose a silent socket", async () => {
    const { simulation, events, stop } = probeSocket();
    await simulation.sleep(30_000);
    await stop();

    expect(events).toEqual([
        ["ping", 10_000],
        ["liveness probe unanswered", 20_000],
    ]);
});

test("ping an answering socket each beat", async () => {
    // answer the first two pings
    const { simulation, probe, events, stop } = probeSocket();
    await simulation.sleep(10_001);
    probe.hear();
    await simulation.sleep(10_001);
    probe.hear();
    await stop();

    expect(events).toEqual([
        ["ping", 10_000],
        ["ping", 20_001],
    ]);
});

test("end a ping's limit sooner", async () => {
    // require an answer in three seconds, two seconds after a ping
    const { simulation, probe, events, stop } = probeSocket();
    await simulation.sleep(12_000);
    const checking = probe.check(3000);
    await simulation.sleep(10_000);
    await checking;
    await stop();

    expect(events).toEqual([
        ["ping", 10_000],
        ["ping", 12_000],
        ["liveness probe unanswered", 15_000],
    ]);
});

test("check a socket soon after a sleep", async () => {
    // sleep an hour, waking without an answer
    const { simulation, clock, events, stop } = probeSocket();
    await simulation.jump(clock.now() + 3_600_000);
    await simulation.sleep(10_000);
    await stop();

    expect(events).toEqual([
        ["ping", 3_600_000],
        ["liveness probe unanswered", 3_603_000],
    ]);
});

test("extend a limit past a sleep", async () => {
    // sleep a minute under a ping, reading its answer on waking
    const { simulation, clock, probe, events, stop } = probeSocket();
    await simulation.sleep(11_000);
    await simulation.jump(clock.now() + 60_000);
    probe.hear();
    await simulation.sleep(9000);
    await stop();

    expect(events).toEqual([
        ["ping", 10_000],
        ["ping", 71_000],
    ]);
});

test("answer for a socket past a beat", async () => {
    // read a recent frame, a late answer and a loss
    const { simulation, probe, clock, events, stop } = probeSocket();
    const recent = await probe.isAnswering(undefined);
    await simulation.jump(clock.now() + 60_000);
    const answering = probe.isAnswering(undefined);
    probe.hear();
    const answered = await answering;
    await simulation.jump(clock.now() + 60_000);
    const lost = await simulation.wait(probe.isAnswering(undefined));
    await stop();

    expect({ recent, answered, lost, events }).toEqual({
        recent: true,
        answered: true,
        lost: false,
        events: [
            ["ping", 60_000],
            ["ping", 60_000],
            ["ping", 120_000],
            ["ping", 120_000],
            ["liveness probe unanswered", 123_000],
        ],
    });
});
