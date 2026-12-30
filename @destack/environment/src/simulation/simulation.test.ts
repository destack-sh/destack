import { present, schema, Uuid } from "@destack/schema";
import { SeverityNumber } from "@opentelemetry/api";
import { expect, test, refusal } from "@destack/test";
import { LONGEST_DELAY, Random, type ServerSocket, type Socket, Crypto } from "../index.ts";
import {
    type NodeStart,
    SimulatedClock,
    SimulatedRandom,
    Simulation,
    SimulationOptions,
} from "./index.ts";
import { BunNetwork } from "../network/bun.ts";
import { BunFileSystem } from "../file/bun.ts";
import { BunSimulationRuntime } from "./bun.ts";
import type { SimulationStep } from "./step.ts";
import { join, relative } from "node:path";
import { testSimulationOptions } from "@destack/test/world";
import { testHost } from "@destack/test/host";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

/** The random bytes a test socket's name takes, as a host names its sockets. */
const SOCKET_NAME_BYTES = 8;

/** The workers racing on host work in a replayed world. */
const WORKERS = 8;

/** The rounds of host work each racing worker takes. */
const ROUNDS = 6;

/** The sites a refused world work and its host work began at. */
const Refusal = schema.object({ world: schema.string(), operation: schema.string() });

/** The simulations' start: 2026-10-16 at midnight UTC. */
const START = Date.UTC(2026, 9, 16);
/** The encoder of the socket tests' lines. */
const ENCODER = new TextEncoder();
/** The decoder of the socket tests' lines. */
const DECODER = new TextDecoder();

test("release waits in deadline order", async () => {
    // pass two of three waits
    const clock = new SimulatedClock(START);
    const released: number[] = [];
    for (const delay of [300, 100, 200]) {
        void clock.sleep(delay).then(() => released.push(delay));
    }
    clock.advance(250);
    await Promise.resolve();

    // release passed waits in order
    expect([released, clock.next]).toEqual([[100, 200], START + 300]);
    expect(() => clock.set(START)).toThrow(
        new RangeError(`a simulated clock at ${START + 250} ms cannot go back to ${START} ms`),
    );

    // round a fractional wait up to the next whole millisecond, and refuse a fractional time
    void clock.sleep(0.5).then(() => released.push(0.5));
    expect(clock.next).toBe(START + 251);
    expect(() => clock.set(START + 251.5)).toThrow(
        new RangeError(`a simulated clock moves in whole milliseconds, not to ${START + 251.5} ms`),
    );
});

test("release passed waits on pause", async () => {
    // flow past a wait's deadline on the system's time, then pause before its timer fires
    const clock = new SimulatedClock(START).resume();
    let isReleased = false;
    void clock.sleep(1).then(() => (isReleased = true));
    const flowed = Date.now() + 5;
    while (Date.now() < flowed) {
        // let the system's time pass without yielding to the timer
    }
    clock.pause();
    await Promise.resolve();

    // release it at the pause, leaving no wait before the clock's reading
    expect([isReleased, clock.next]).toEqual([true, undefined]);
});

test("abort timeout signals", async () => {
    // start a timeout of a second and move the clock to just before it
    const clock = new SimulatedClock(START);
    const signal = clock.timeout(1000);
    const aborted = new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve());
    });
    clock.advance(999);
    const early = signal.aborted;

    // move past it and wait for the abort
    clock.advance(1);
    await aborted;
    const reason: unknown = signal.reason;
    const name = reason instanceof DOMException ? reason.name : reason;

    // abort once passed, as the web's timeout signal does, beginning no counted wait
    expect([early, signal.aborted, name, clock.begun]).toEqual([false, true, "TimeoutError", 0]);
});

/** Draw six bytes and an integer below a thousand from a seed. */
function draw(seed: number) {
    const random = new SimulatedRandom(seed);

    return [[...random.bytes(6)], Random.int(random, 1000)];
}

test("trace work as spans", async () => {
    // run an operation, jump a second, then run a world task that fails
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        isTracing: true,
    });
    const { scheduler } = simulation;
    await scheduler.run(
        () =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, 1);
            }),
    );
    await simulation.jump(START + 1000);
    const failed = await scheduler
        .task(() => Promise.reject(new Error("refused")))
        .catch((error: Error) => error.message);
    await simulation.idle();

    // read each span's name, what work it was, its status and its times from the start
    const spans = simulation.telemetry.spans.map((span) => ({
        name: span.name,
        kind: span.attributes["destack.simulation.kind"],
        status: span.status.code,
        from: span.startTime[0] * 1000 - START,
        to: span.endTime[0] * 1000 - START,
    }));

    expect({ failed, spans }).toEqual({
        failed: "refused",
        spans: [
            { name: "destack.simulation.work", kind: "operation", status: 0, from: 0, to: 0 },
            { name: "destack.simulation.work", kind: "task", status: 2, from: 1000, to: 1000 },
        ],
    });
});

test("log unfinished work", async () => {
    // leave a span running and a turn blocked in a world, then log its unfinished work
    await using simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const tracer = simulation.telemetry.tracers.getTracer("notes");
    const span = tracer.startSpan("note.read", { attributes: { step: 3 } });
    const turn = Promise.withResolvers<void>();
    simulation.scheduler.block(turn.promise, () => ({ "destack.turn.holder": "note.write" }));
    simulation.logUnfinished();
    span.end();
    turn.resolve();

    // expect the warn record with its counts, the blocked turn, then the span's own record in its trace
    const context = span.spanContext();
    const records = simulation.telemetry.logs.map((record) => ({
        name: record.eventName,
        severity: record.severityNumber,
        span: record.spanContext?.spanId,
        attributes: { ...record.attributes, duration_ms: undefined },
    }));
    expect(records).toEqual([
        {
            name: "destack.simulation.unfinished",
            severity: SeverityNumber.WARN,
            span: undefined,
            attributes: {
                "destack.simulation.pending.count": 0,
                "destack.simulation.running.count": 1,
                "destack.simulation.blocked.count": 1,
                duration_ms: undefined,
            },
        },
        {
            name: "destack.simulation.work.blocked",
            severity: SeverityNumber.WARN,
            span: undefined,
            attributes: { "destack.turn.holder": "note.write", duration_ms: undefined },
        },
        {
            name: "destack.simulation.span.running",
            severity: SeverityNumber.WARN,
            span: context.spanId,
            attributes: {
                step: 3,
                "destack.simulation.span.name": "note.read",
                duration_ms: undefined,
            },
        },
    ]);
});

test("skew node clocks by seed", async () => {
    // read two skewed nodes' clocks against the world's
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        skew: { offset: 500, drift: 100 },
    });
    const left = simulation.environment("left").clock;
    const right = simulation.environment("right").clock;
    const offsets = [left.now() - START, right.now() - START];

    // sleep a node's ten seconds, reading how much world time passed
    await simulation.wait(left.sleep(10_000));
    const slept = simulation.clock.now() - START;

    // bump the right node back a second
    const before = right.now();
    simulation.bump("right", -1000);
    const bumped = right.now() - before;

    // draw offsets within half a second, the left node running slow by its drift
    expect({ offsets, slept, bumped }).toEqual({
        offsets: [-398, -329],
        slept: 10_001,
        bumped: -1000,
    });

    // refuse a bump of an unknown node, and of a node in a world without skew
    await using plain = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    expect(() => plain.bump("node", 1)).toThrow(new TypeError("the world has no node 'node'"));
    plain.environment("node");
    expect(() => plain.bump("node", 1)).toThrow(
        new TypeError("node 'node' reads the world's clock: give the world a skew"),
    );
});

test("share files in memory", async () => {
    // write a file from one node and read it from another in a memory world
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        files: "memory",
    });
    const writer = simulation.environment("writer").files;
    const reader = simulation.environment("reader").files;
    const directory = await writer.makeTemporaryDirectory("notes-");
    await writer.writeTextFile(join(directory, "note.txt"), "in memory");

    // read it back, and look for it on the host
    const read = await reader.readTextFile(join(directory, "note.txt"));
    const isOnHost = await new BunFileSystem().exists(join(directory, "note.txt"));

    expect({ read, isOnHost }).toEqual({ read: "in memory", isOnHost: false });
});

test("draw deterministically from seeds", () => {
    // match draws by seed
    const [first, again, other] = [draw(7), draw(7), draw(8)];
    expect([first === again, first]).toEqual([false, again]);
    expect(other).not.toEqual(first);
});

test("pause one route's bodies", async () => {
    // serve a node answering each path, and pause the bodies the server sends the client for /paused
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 3,
        start: START,
    });
    simulation.network.server("server").http({
        hostname: "server.test",
        port: 443,
        fetch: (request) => Response.json({ path: new URL(request.url).pathname }),
    });
    const client = simulation.environment("client").network;
    const paused = simulation.network.pause("server", "client", (target) =>
        target.endsWith("/paused"),
    );
    const read = async (path: string): Promise<unknown> => {
        const response = await client.fetch(new Request(`https://server.test${path}`));
        const body: unknown = await response.json();

        return body;
    };

    // read another route while the paused one waits, then resume it
    const waiting = read("/paused");
    await simulation.wait(paused.waiting);
    const crossed: unknown = await simulation.wait(read("/free"));
    paused.resume();
    const resumed: unknown = await simulation.wait(waiting);

    expect({ crossed, resumed }).toEqual({
        crossed: { path: "/free" },
        resumed: { path: "/paused" },
    });
});

/** Route requests through latency, a partition and loss in a seeded world, reading its events. */
async function routeRequests(seed: number) {
    // request through latency, tracing what happens
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed,
        start: START,
        isTracing: true,
    });
    simulation.network.server("server").http({
        hostname: "server.test",
        port: 443,
        fetch: (request) => Response.json({ path: new URL(request.url).pathname }),
    });
    simulation.network.degrade({ delay: { least: 10, most: 20 } });
    const client = simulation.environment("client").network;
    const body: unknown = await simulation.wait(
        client.fetch(new Request("https://server.test/notes")).then((response) => response.json()),
    );

    // request through a partition and full loss
    simulation.network.partition("client", "server");
    const partitioned = await simulation.wait(
        client.fetch(new Request("https://server.test/")).catch((error: Error) => error.message),
    );
    simulation.network.heal();
    simulation.network.degrade({ drop: 1 });
    const dropped = await simulation.wait(
        client.fetch(new Request("https://server.test/")).catch((error: Error) => error.message),
    );

    // read the world's events from its telemetry, with their times and fields
    const events = simulation.telemetry.logs.map((record) => ({
        name: record.eventName,
        at: record.hrTime,
        attributes: record.attributes,
    }));

    return { body, partitioned, dropped, events };
}

test("route through latency and loss", async () => {
    // replay the events by seed
    const [first, again] = [await routeRequests(3), await routeRequests(3)];
    expect({
        body: first.body,
        partitioned: first.partitioned,
        dropped: first.dropped,
        names: first.events.map((event) => event.name),
        replayed: first.events,
    }).toEqual({
        body: { path: "/notes" },
        partitioned: "fetch failed: client cannot reach server",
        dropped: "fetch failed: the request to https://server.test was lost",
        names: [
            "destack.simulation.degrade",
            "destack.simulation.timer",
            "destack.simulation.request",
            "destack.simulation.timer",
            "destack.simulation.partition",
            "destack.simulation.refusal",
            "destack.simulation.heal",
            "destack.simulation.degrade",
            "destack.simulation.loss",
        ],
        replayed: again.events,
    });
});

test("route names to hosts", async () => {
    // serve a wildcard below the domain, a nearer wildcard below it, and one exact host
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const serve = (node: string, hostname: string) =>
        simulation.network.server(node).http({
            hostname,
            port: 443,
            fetch: () => new Response(node),
        });
    serve("relay", "*.destack.computer");
    serve("nearer", "*.eu.destack.computer");
    serve("exact", "laptop--example.destack.computer");
    const client = simulation.environment("client").network;
    const answer = (host: string) =>
        client.fetch(new Request(`https://${host}/`)).then(
            (response) => response.text(),
            (error: Error) => error.message,
        );

    expect([
        await answer("laptop--example.destack.computer"),
        await answer("desktop--example.destack.computer"),
        await answer("a.b.destack.computer"),
        await answer("desktop.eu.destack.computer"),
        await answer("destack.computer"),
    ]).toEqual([
        "exact",
        "relay",
        "relay",
        "nearer",
        "fetch failed: nothing serves https://destack.computer",
    ]);
});

test("route localhost names", async () => {
    // serve the loopback on one port, and nothing on another
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    simulation.network.server("machine").http({
        hostname: "127.0.0.1",
        port: 4000,
        fetch: (request) => new Response(new URL(request.url).hostname),
    });
    const client = simulation.environment("client").network;
    const answer = (url: string) =>
        client.fetch(new Request(url)).then(
            (response) => response.text(),
            (error: Error) => error.message,
        );

    expect([
        await answer("http://localhost:4000/"),
        await answer("http://notes--home--example.localhost:4000/"),
        await answer("http://notes--home--example.localhost:4001/"),
        await answer("http://localhost.example:4000/"),
    ]).toEqual([
        "localhost",
        "notes--home--example.localhost",
        "fetch failed: nothing serves http://notes--home--example.localhost:4001",
        "fetch failed: nothing serves http://localhost.example:4000",
    ]);
});

test("skip to the next timer", async () => {
    // sleep a day, then wait on nothing
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    let isAwake = false;
    void simulation.clock.sleep(24 * 60 * 60_000).then(() => (isAwake = true));
    await simulation.until(() => isAwake);
    const woke = simulation.clock.now();
    const refused = await simulation.until(() => false).catch((error: Error) => error.message);

    // skip the day and refuse the idle run
    expect([woke - START, refused]).toEqual([
        24 * 60 * 60_000,
        "the world went idle with nothing left to do",
    ]);
});

test("hold time while work runs", async () => {
    // start a timer a minute out, and track work that settles on the system's time
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    let isFired = false;
    void simulation.clock.sleep(60_000).then(() => (isFired = true));
    const work = Promise.withResolvers<void>();
    void simulation.scheduler.task(() => work.promise);
    let held: [number, boolean] | undefined;
    setTimeout(() => {
        held = [simulation.clock.now() - START, isFired];
        work.resolve();
    }, 20);

    // run until the timer fires
    await simulation.until(() => isFired);
    const fired = simulation.clock.now() - START;

    // run to a time past one more timer
    let isLater = false;
    void simulation.clock.sleep(15_000).then(() => (isLater = true));
    await simulation.run(START + 90_000);

    // stay at the start while the work runs, reach the timer only after it settled, and stop at the time
    expect({
        held,
        fired,
        reached: simulation.clock.now() - START,
        inFlight: simulation.scheduler.inFlight,
        isLater,
    }).toEqual({ held: [0, false], fired: 60_000, reached: 90_000, inFlight: 0, isLater: true });
});

/** Answer an in-process call after 20 ms of the system's time, busy before its head. */
async function answerSlowly(): Promise<Response> {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
    });

    return new Response("done");
}

test("hold the clock until response head", async () => {
    // answer a long poll at once, its body ending on a timer a minute out, and a slow call after a turn of work
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const longPoll = () =>
        new Response(
            new ReadableStream({
                start: (controller) =>
                    void simulation.clock.sleep(60_000).then(() => controller.close()),
            }),
        );
    let isAnswered = false;
    void simulation.clock.sleep(1000).then(() => undefined);

    // call both in process, tracking each until its head
    const polled = await simulation.scheduler.task(() => Promise.resolve(longPoll()));
    const answered = simulation.scheduler
        .task(() => answerSlowly())
        .then((response) => {
            isAnswered = true;

            return response;
        });
    await simulation.until(() => isAnswered);
    const answeredAt = simulation.clock.now() - START;
    const ended = polled.text().then(() => simulation.clock.now() - START);
    await simulation.run(START + 60_000);

    // answer the slow call before time moves, and end the poll's body at its timer
    expect({ answeredAt, text: await (await answered).text(), ended: await ended }).toEqual({
        answeredAt: 0,
        text: "done",
        ended: 60_000,
    });
});

test("count WebCrypto in flight", async () => {
    // digest on a node's crypto, reading the work in flight at once and once it settled
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { crypto } = simulation.environment("node");
    const digest = crypto.digest("SHA-256", new Uint8Array(4));
    const during = simulation.scheduler.inFlight;
    const bytes = (await digest).byteLength;
    const after = simulation.scheduler.inFlight;

    expect({ during, bytes, after }).toEqual({ during: 1, bytes: 32, after: 0 });
});

test("crash and restart a node", async () => {
    // tick each second, counting starts
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const stored = { starts: 0 };
    let ticks = 0;
    const node = simulation.node("worker");
    const work: NodeStart<{ readonly memory: string }> = async (environment, signal) => {
        stored.starts += 1;
        void (async () => {
            while (!signal.aborted) {
                await environment.clock.sleep(1000, signal).catch(() => undefined);
                ticks += signal.aborted ? 0 : 1;
            }
        })();

        return { memory: "fresh" };
    };
    await node.start(work);

    // crash, wait and restart
    await simulation.sleep(3000);
    node.crash();
    const whileDown = ticks;
    await simulation.sleep(3000);
    const crashed = ticks;
    const restarted = await node.start(work);

    // stop ticks on crash and start again
    expect({ whileDown, crashed, starts: stored.starts, memory: restarted }).toEqual({
        whileDown: 3,
        crashed: 3,
        starts: 2,
        memory: { memory: "fresh" },
    });
});

test("bridge the host into the world", async () => {
    // serve echo.test's sockets in the world, and bridge the host in as the lab
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { events } = serveEcho(simulation, "server");
    const bridge = simulation.network.bridge("lab");
    const { port } = bridge.url;

    // ask a plain request, which the echo refuses without an upgrade, and one for a host outside .localhost
    const plain = await fetch(`http://echo.test.localhost:${port}/`);
    const outside = await fetch(`http://127.0.0.1:${port}/`);

    // open a host WebSocket through the bridge, send a message and read the echo
    const socket = new WebSocket(`ws://echo.test.localhost:${port}/?name=lab`, ["echo"]);
    const echoed = await new Promise<string>((resolve, reject) => {
        socket.addEventListener("open", () => socket.send("hello"));
        socket.addEventListener("message", (event) => resolve(String(event.data)));
        socket.addEventListener("error", () => reject(new Error("the bridged socket failed")));
    });
    socket.close();
    await bridge.stop(true);

    expect({
        plain: [plain.status, await plain.text()],
        outside: [outside.status, await outside.text()],
        echoed,
        opened: events[0],
    }).toEqual({
        plain: [426, "no socket"],
        outside: [421, "the bridge reaches only hosts below .localhost"],
        echoed: "lab: hello",
        opened: "open lab",
    });
});

test("close bridged WebSockets", async () => {
    // open a host WebSocket to the echo through the bridge, then close it from the host
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { events } = serveEcho(simulation, "server");
    simulation.network.server("server").http({
        hostname: "plain.test",
        port: 443,
        fetch: () => new Response("no socket", { status: 426 }),
    });
    const bridge = simulation.network.bridge("lab");
    const { port } = bridge.url;
    const socket = new WebSocket(`ws://echo.test.localhost:${port}/?name=lab`, ["echo"]);
    await new Promise<void>((resolve) => {
        socket.addEventListener("open", () => resolve(), { once: true });
    });
    const closed = new Promise<void>((resolve) => {
        socket.addEventListener("close", () => resolve(), { once: true });
    });
    socket.close(1000);
    await closed;
    await simulation.idle();

    // ask for a WebSocket the world answers with a plain response
    const refused = await fetch(`http://plain.test.localhost:${port}/`, {
        headers: {
            upgrade: "websocket",
            connection: "upgrade",
            "sec-websocket-version": "13",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
    });
    await bridge.stop(true);

    expect({ events, refused: [refused.status, await refused.text()] }).toEqual({
        events: ["open lab", "close lab 1000"],
        refused: [502, "the world refused the WebSocket"],
    });
});

/** Server an echo of every message and the attachment its sockets were accepted with. */
function serveEcho(simulation: Simulation, node: string) {
    const events: string[] = [];
    const listener = simulation.network.server(node).http<{ readonly name: string }>({
        hostname: "echo.test",
        port: 443,
        fetch: (request) =>
            request.headers.get("upgrade") === "websocket"
                ? {
                      attachment: { name: new URL(request.url).searchParams.get("name") ?? "" },
                      headers: { "sec-websocket-protocol": "echo" },
                  }
                : new Response("no socket", { status: 426 }),
        websocket: {
            open: (socket: ServerSocket<{ readonly name: string }>) =>
                events.push(`open ${socket.attachment.name}`),
            message: (socket, message) =>
                void socket.send(`${socket.attachment.name}: ${String(message)}`),
            close: (socket, code) => events.push(`close ${socket.attachment.name} ${code}`),
        },
    });

    return { events, listener };
}

/** Open a client's socket and read its events as text. */
function open(simulation: Simulation, node: string, name: string) {
    const events: string[] = [];
    const socket = simulation.network.of(node).websocket(`wss://echo.test/?name=${name}`, ["echo"]);
    socket.addEventListener("open", () => events.push(`open ${socket.protocol}`));
    socket.addEventListener("message", (event: MessageEvent) => events.push(String(event.data)));
    socket.addEventListener("close", (event: CloseEvent) => events.push(`close ${event.code}`));

    return { events, socket };
}

test("carry socket messages in order", async () => {
    // open a socket through 5 to 50 ms of latency and send three messages
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    simulation.network.degrade({ delay: { least: 5, most: 50 } });
    const server = serveEcho(simulation, "server");
    const client = open(simulation, "browser", "ada");
    await simulation.until(() => client.socket.readyState === WebSocket.OPEN);
    for (const message of ["one", "two", "three"]) {
        client.socket.send(message);
    }
    await simulation.until(() => client.events.length === 4);
    client.socket.close();
    await simulation.until(() => client.events.length === 5);

    // the answers arrived in order, and the close reached both ends
    expect([client.events, server.events]).toEqual([
        ["open echo", "ada: one", "ada: two", "ada: three", "close 1005"],
        ["open ada", "close ada 1005"],
    ]);
});

test("forward an upgrade's headers to the socket's server", async () => {
    // record the head of each upgrade the server accepts
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    const heads: string[][] = [];
    simulation.network.server("server").http({
        hostname: "machine.test",
        port: 443,
        fetch: (request) => {
            heads.push(
                ["forwarded", "origin", "sec-websocket-protocol"].map(
                    (name) => request.headers.get(name) ?? "",
                ),
            );

            return { attachment: undefined, headers: { "sec-websocket-protocol": "orpc" } };
        },
        websocket: { open: () => undefined, message: () => undefined, close: () => undefined },
    });

    // forward a page's upgrade to the machine, as a relay does
    const upgrade = new Request("https://notes.example.test/connect", {
        headers: {
            upgrade: "websocket",
            connection: "Upgrade",
            origin: "https://notes.example.test",
            forwarded: "host=notes.example.test;proto=https",
            "sec-websocket-protocol": "orpc",
        },
    });
    const { network } = simulation.environment("relay");
    const socket = network.forward(upgrade, "wss://machine.test/connect");
    await simulation.until(() => socket.readyState === WebSocket.OPEN);
    socket.close();

    expect([heads, socket.protocol]).toEqual([
        [["host=notes.example.test;proto=https", "https://notes.example.test", "orpc"]],
        "orpc",
    ]);
});

test("fail refused sockets", async () => {
    // refuse every upgrade with a streamed body, recording its cancellation
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    const cancelled: string[] = [];
    simulation.network.server("server").http({
        hostname: "echo.test",
        port: 443,
        fetch: () =>
            new Response(new ReadableStream({ cancel: () => void cancelled.push("cancelled") }), {
                status: 503,
            }),
    });
    const refused = open(simulation, "laptop", "ada");
    await simulation.until(() => refused.events.length === 1);
    expect([refused.events, cancelled]).toEqual([["close 1006"], ["cancelled"]]);
});

test("fail sockets to unserved hosts at once", async () => {
    // open a socket to a host nothing serves
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    const refused = open(simulation, "laptop", "ada");
    await simulation.until(() => refused.events.length === 1);

    // the socket closed abnormally, before any time passed
    expect([refused.events, simulation.clock.now()]).toEqual([["close 1006"], START]);
});

test("break sockets on partition", async () => {
    // serve the echo from a node, and open one socket to be cut off and one to see the crash
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    const server = simulation.node("server");
    const serve = async () => serveEcho(simulation, "server").listener;
    await server.start(serve);
    const cut = open(simulation, "browser", "ada");
    const crashed = open(simulation, "laptop", "grace");
    await simulation.until(() => cut.events.length === 1 && crashed.events.length === 1);

    // cut the browser off, then crash the server and connect it while it is down
    simulation.network.partition("browser", "server");
    server.crash();
    const down = open(simulation, "laptop", "lin");
    await simulation.until(() => down.events.length === 1);

    // restart it, and close an open socket by stopping its listener
    const listener = await server.start(serve);
    const stopped = open(simulation, "laptop", "ming");
    await simulation.until(() => stopped.events.length === 1);
    await listener.stop(true);
    await simulation.until(() => stopped.events.length === 2);

    // each socket ended the way its fault ends a connection
    expect([cut.events, crashed.events, down.events, stopped.events]).toEqual([
        ["open echo", "close 1006"],
        ["open echo", "close 1006"],
        ["close 1006"],
        ["open echo", "close 1001"],
    ]);
});

test("tell a node its network came back", async () => {
    // wait for an isolated node's network, and for one whose signal already aborted
    await using simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const { network } = simulation.environment("app");
    simulation.network.isolate("app");
    let isBack = false;
    const back = network.online(new AbortController().signal).then(() => {
        isBack = true;
    });
    await network.online(AbortSignal.abort());
    const isBackBefore = isBack;

    // join the node again
    simulation.network.rejoin("app");
    await back;
    expect({ isBackBefore, isBack }).toEqual({ isBackBefore: false, isBack: true });
});

test("connect over Unix sockets", async () => {
    // listen at a Unix socket on one node, then isolate both nodes and drop every network delivery
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const listener = await simulation.network.server("database").socket({
        unix: "/run/destack.sock",
        accept: (socket) => void socket.readable.pipeTo(socket.writable).catch(() => undefined),
    });
    simulation.network.isolate("database");
    simulation.network.isolate("app");
    simulation.network.degrade({ drop: 1 });

    // echo a line from another node, refuse a path nothing listens at, and refuse TLS toward the socket
    const { network } = simulation.environment("app");
    const socket = network.connect({ unix: "/run/destack.sock" });
    const echoed = (async () => {
        await socket.opened;
        const writer = socket.writable.getWriter();
        await writer.write(ENCODER.encode("ping"));
        const { value } = await socket.readable.getReader().read();

        return DECODER.decode(value);
    })();
    const refused = network
        .connect({ unix: "/run/missing.sock" })
        .opened.catch((error: Error) => coded(error));
    const insecure = (() => {
        try {
            return network.connect({ unix: "/run/destack.sock" }, { secureTransport: "on" });
        } catch (error) {
            return error;
        }
    })();

    expect([listener.address, await echoed, await refused, insecure]).toEqual([
        { unix: "/run/destack.sock" },
        "ping",
        "ConnectionRefused: connection refused: nothing listens at /run/missing.sock",
        new TypeError("a Unix socket connection cannot use TLS"),
    ]);
    await socket.close();
    await listener.stop();
});

/** Listen for socket connections on a node, echoing each line back in upper case. */
async function listenUpper(simulation: Simulation, node: string) {
    const accepted: Socket[] = [];
    const listener = await simulation.network.server(node).socket({
        hostname: "smtp.test",
        port: 25,
        accept: (socket) => {
            accepted.push(socket);
            const upper = new TransformStream<Uint8Array, Uint8Array>({
                transform: (chunk, controller) =>
                    controller.enqueue(ENCODER.encode(DECODER.decode(chunk).toUpperCase())),
            });
            void socket.readable
                .pipeThrough(upper)
                .pipeTo(socket.writable)
                .catch(() => undefined);
        },
    });

    return { accepted, listener };
}

/** Read a failure as its error code and message. */
function coded(error: Error): string {
    return `${"code" in error ? String(error.code) : "uncoded"}: ${error.message}`;
}

/** Connect a node's TCP connection to the listener, reading what arrives as text. */
function connectUpper(simulation: Simulation, node: string) {
    const received: string[] = [];
    const socket = simulation.network
        .of(node)
        .connect({ hostname: "smtp.test", port: 25 }, { secureTransport: "starttls" });
    const read = socket.readable
        .pipeTo(new WritableStream({ write: (chunk) => void received.push(DECODER.decode(chunk)) }))
        .then(
            () => "ended",
            (error: Error) => coded(error),
        );

    return { received, read, socket };
}

test("carry TCP bytes in order", async () => {
    // connect through 5 to 50 ms of latency, and ask for TLS in plain text
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    simulation.network.degrade({ delay: { least: 5, most: 50 } });
    await listenUpper(simulation, "mail");
    const client = connectUpper(simulation, "app");
    let isOpen = false;
    void client.socket.opened.then(() => (isOpen = true));
    await simulation.until(() => isOpen);
    const writer = client.socket.writable.getWriter();
    await writer.write(ENCODER.encode("ehlo\r\n"));
    await writer.write(ENCODER.encode("starttls\r\n"));
    await simulation.until(() => client.received.length === 2);

    // start TLS, refuse the old socket's writes, and talk over the new one
    const secure = client.socket.startTls();
    const stale = await writer
        .write(ENCODER.encode("noop\r\n"))
        .catch((error: Error) => error.message);
    const answered: string[] = [];
    void secure.readable.pipeTo(
        new WritableStream({ write: (chunk) => void answered.push(DECODER.decode(chunk)) }),
    );
    await secure.writable.getWriter().write(ENCODER.encode("quit\r\n"));
    await simulation.until(() => answered.length === 1);

    // close the new socket, which ends the server's end too
    let isClosed = false;
    void secure.close().then(() => (isClosed = true));
    await simulation.until(() => isClosed);

    // refuse TLS on a plain connect
    const plain = simulation.network.of("app").connect({ hostname: "smtp.test", port: 25 });
    const refused = (() => {
        try {
            plain.startTls();

            return "started";
        } catch (error) {
            return error instanceof Error ? error.message : "refused";
        }
    })();

    // answer in order, the old readable ending at the upgrade, and the new socket after it
    expect({
        received: client.received,
        read: await client.read,
        stale,
        answered,
        isNew: secure !== client.socket,
        refused,
    }).toEqual({
        received: ["EHLO\r\n", "STARTTLS\r\n"],
        read: "ended",
        stale: "the connection started TLS on another socket",
        answered: ["QUIT\r\n"],
        isNew: true,
        refused: "only a connection connected with starttls can start TLS",
    });
});

test("half-close TCP connections", async () => {
    // serve a node that answers each chunk once and records what it reads
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    simulation.network.degrade({ delay: { least: 5, most: 50 } });
    const served: string[] = [];
    let serverRead = "";
    await simulation.network.server("mail").socket({
        hostname: "smtp.test",
        port: 25,
        accept: (socket) => {
            const writer = socket.writable.getWriter();
            serverRead = "reading";
            void socket.readable
                .pipeTo(
                    new WritableStream({
                        write: async (chunk) => {
                            served.push(DECODER.decode(chunk));
                            await writer.write(ENCODER.encode("250 ok\r\n"));
                        },
                    }),
                )
                .then(() => (serverRead = "ended"));
        },
    });

    // write a line and close at once, before the answer arrives
    const socket = simulation.network.of("app").connect({ hostname: "smtp.test", port: 25 });
    const received: string[] = [];
    const read = socket.readable.pipeTo(
        new WritableStream({ write: (chunk) => void received.push(DECODER.decode(chunk)) }),
    );
    await simulation.wait(socket.opened);
    await simulation.wait(socket.writable.getWriter().write(ENCODER.encode("quit\r\n")));
    const closes = [socket.close(), socket.close()];
    await simulation.wait(Promise.all(closes));
    await simulation.wait(read);

    // deliver the answer sent before the server saw the end, and end both ways
    expect({ served, received, serverRead }).toEqual({
        served: ["quit\r\n"],
        received: ["250 ok\r\n"],
        serverRead: "ended",
    });
});

test("refuse TCP without a listener", async () => {
    // connect an unserved address, then serve and open three connections
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 9,
        start: START,
    });
    const unserved = connectUpper(simulation, "app");
    const refused = await unserved.socket.opened.catch(coded);
    const server = await listenUpper(simulation, "mail");
    const [cut, crashed, stopped] = [
        connectUpper(simulation, "app"),
        connectUpper(simulation, "worker"),
        connectUpper(simulation, "cron"),
    ];
    await simulation.until(() => server.accepted.length === 3);

    // cut the app off, release the worker, and stop the listener
    simulation.network.partition("app", "mail");
    simulation.network.release("worker");
    await server.listener.stop();
    const written = await cut.socket.writable
        .getWriter()
        .write(ENCODER.encode("late\r\n"))
        .catch(coded);

    // each connection broke the way its fault breaks a transport
    const reads = [cut.read, crashed.read, stopped.read, unserved.read];
    expect([refused, written, ...(await Promise.all(reads))]).toEqual([
        "ConnectionRefused: connection refused: nothing listens at smtp.test:25",
        "ECONNRESET: the connection app mail broke",
        "ECONNRESET: the connection app mail broke",
        "ECONNRESET: the connection worker mail broke",
        "ECONNRESET: the connection cron mail broke",
        "ConnectionRefused: connection refused: nothing listens at smtp.test:25",
    ]);
});

test("await work through timers", async () => {
    // await work waiting on the clock in a running world
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const timed = (async () => {
        await simulation.sleep(60_000);

        return "done";
    })();

    // settle the clock's work at its sleep
    expect([await timed, simulation.clock.now() - START]).toEqual(["done", 60_000]);
});

test("refuse busy work", async () => {
    // keep tracking work that re-enqueues itself each event loop turn
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        livelockTurns: 1000,
    });
    const stop = new AbortController();
    const spinning = (async () => {
        while (!stop.signal.aborted) {
            await simulation.scheduler.task(
                () =>
                    new Promise<void>((resolve) => {
                        setImmediate(resolve);
                    }),
            );
        }
    })();
    const refused = await simulation.sleep(1000).then(
        () => "settled",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    stop.abort();
    const spun = await spinning.then(
        () => "stopped",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // refuse at the busy limit, the report leading with the spinning work's count and kind,
    //  and reject the spinning work's waiter with the same failure
    const [heading, site = ""] = refused.split("\n");
    expect([
        heading,
        site.split(" ").slice(0, 2),
        simulation.clock.now() - START,
        spun === refused,
    ]).toEqual([
        "the simulation kept busy for 1000 turns without moving time:",
        ["100x", "task"],
        0,
        true,
    ]);
});

test("settle slow host round trips", async () => {
    // serve a loopback reply after a delay of real time
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async () => {
            await Bun.sleep(20);

            return new Response("late");
        },
    });

    // wait on the round trip as host work while a timer waits
    try {
        await using simulation = new Simulation({
            ...testSimulationOptions(),
            seed: 1,
            start: START,
        });
        const reply = simulation.scheduler.run(() =>
            fetch(server.url).then((response) => response.text()),
        );
        expect([await reply, simulation.clock.now() - START]).toEqual(["late", 0]);
    } finally {
        await server.stop(true);
    }
});

test("hold the clock for child output", async () => {
    // race a slow child's output against a one-millisecond timer
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock, process } = simulation.environment("host");
    const child = process.spawn(["sh", "-c", "sleep 0.05; echo done"]);
    const first = Promise.race([
        child.output().then(({ code, stdout }) => [code, DECODER.decode(stdout)]),
        clock.sleep(1).then(() => "timed out"),
    ]);

    expect([await first, clock.now() - START]).toEqual([[0, "done\n"], 0]);
});

test("refuse unsettled tracked work", async () => {
    // track work that never settles while a timer waits, failing after a short stall
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        stallTimeout: 100,
    });
    void simulation.scheduler.task(
        () =>
            new Promise<void>(() => {
                // never settle
            }),
    );
    const refused = await simulation.sleep(1000).then(
        () => "settled",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // refuse the deadlock naming the one work in flight, the time unmoved
    const [header, ...sites] = refused.split("\n");
    expect([header, sites.length, simulation.clock.now() - START]).toEqual([
        "the world's work waits on simulated time, which cannot move while it is in flight:",
        1,
        0,
    ]);
});

test("restore a world by label", async () => {
    // draw ids in a parent and image it, then restore it twice by one label and once by another
    await using parent = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const drawn = drawIds(parent);
    await parent.jump(parent.clock.now() + 1000);
    const image = await parent.image(parent.root);
    await using first = Simulation.restore(image, "copy", testSimulationOptions());
    await using again = Simulation.restore(
        { seed: 1, time: START + 1000, mounts: {} },
        "copy",
        testSimulationOptions(),
    );
    await using other = Simulation.restore(image, "other", testSimulationOptions());
    const restored = { first: drawIds(first), again: drawIds(again), other: drawIds(other) };

    // repeat a label's draws, draw others for another label, and none of the parent's
    const all = [...drawn, ...restored.first, ...restored.other];
    expect({
        starts: [first.clock.now(), again.clock.now(), other.clock.now()],
        again: restored.again,
        distinct: new Set(all).size,
    }).toEqual({
        starts: [START + 1000, START + 1000, START + 1000],
        again: restored.first,
        distinct: 9,
    });
});

/** Draw three ids in a world. */
function drawIds(world: Simulation): string[] {
    return Array.from({ length: 3 }, () => Uuid.v7(world.environment("app")));
}

test("jump a day at once", async () => {
    // count the beats of a loop waiting ten seconds between beats
    const beats = async (move: (simulation: Simulation) => Promise<void>) => {
        await using simulation = new Simulation({
            ...testSimulationOptions(),
            seed: 1,
            start: START,
        });
        const { clock } = simulation.environment("node");
        let count = 0;
        const stop = new AbortController();
        const loop = (async () => {
            for (;;) {
                await clock.sleep(10_000, stop.signal);
                count += 1;
            }
        })().catch(() => undefined);
        await move(simulation);
        stop.abort();
        await loop;

        return { count, now: simulation.clock.now() };
    };

    // run an hour through every beat, and jump a day with a single beat
    expect({
        run: await beats((simulation) => simulation.sleep(3_600_000)),
        jump: await beats((simulation) => simulation.jump(START + 86_400_000)),
    }).toEqual({
        run: { count: 360, now: START + 3_600_000 },
        jump: { count: 1, now: START + 86_400_000 },
    });
});

test("jump after settled work", async () => {
    // await a sleep, then jump at once
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock } = simulation.environment("node");
    await simulation.wait(clock.sleep(1000));
    await simulation.jump(START + 60_000);
    const jumped = simulation.clock.now() - START;

    // refuse a jump while another jumps
    const pending = simulation.jump(START + 120_000);
    const refused = await simulation.jump(START + 180_000).then(
        () => "jumped",
        (error: unknown) => (error instanceof Error ? error.message : "refused"),
    );
    await pending;

    expect([jumped, refused]).toEqual([60_000, "a simulation cannot jump while it jumps"]);
});

test("lose aborted requests", async () => {
    // serve a hung origin, and one whose answer the network cuts on its way back
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const server = simulation.network.server("server");
    server.http({ hostname: "hung.test", port: 443, fetch: () => new Promise<Response>(() => {}) });
    const cancelled: string[] = [];
    server.http({
        hostname: "cut.test",
        port: 443,
        fetch: () => {
            simulation.network.partition("client", "server");

            return new Response(
                new ReadableStream({
                    cancel: (reason: Error) => {
                        cancelled.push(reason.message);
                    },
                }),
            );
        },
    });
    const { clock, network } = simulation.environment("client");
    const failure = (url: string, signal?: AbortSignal) =>
        simulation.wait(
            network.fetch(new Request(url, signal === undefined ? {} : { signal })).then(
                (response) => response.text(),
                (error: Error) => [error.name, error.message],
            ),
        );
    const hung = await failure("https://hung.test/", clock.timeout(1000));
    const cut = await failure("https://cut.test/");
    simulation.network.heal();

    // stop an old listener after the address serves again, keeping the new one
    const old = server.http({
        hostname: "again.test",
        port: 443,
        fetch: () => new Response("old"),
    });
    simulation.network.release("server");
    server.http({ hostname: "again.test", port: 443, fetch: () => new Response("new") });
    await old.stop();
    const again = await failure("https://again.test/");

    // expect the lost answer's body cancelled at its sender, as a reset connection does
    expect({ hung, cut, cancelled, again }).toEqual({
        hung: ["TimeoutError", "GET https://hung.test/ timed out"],
        cut: ["TypeError", "fetch failed: the response from https://cut.test was lost"],
        cancelled: ["fetch failed: the response from https://cut.test was lost"],
        again: "new",
    });
});

test("fail streamed bodies on abort", async () => {
    // serve a stream that sends one chunk and never ends, noting its cancellation
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    let cancelled: Error | undefined;
    simulation.network.server("server").http({
        hostname: "stream.test",
        port: 443,
        fetch: () =>
            new Response(
                new ReadableStream({
                    start: (controller) => {
                        controller.enqueue(new TextEncoder().encode("first"));
                    },
                    cancel: (reason) => {
                        cancelled = reason instanceof Error ? reason : undefined;
                    },
                }),
            ),
    });

    // read the first chunk, then abort the request and read on
    const { network } = simulation.environment("client");
    const controller = new AbortController();
    const response = await network.fetch(
        new Request("https://stream.test/", { signal: controller.signal }),
    );
    const reader = present(response.body, "the streamed body").getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    controller.abort(new DOMException("stopped", "AbortError"));
    const rest = await reader.read().then(
        () => "read",
        (error: Error) => [error.name, error.message],
    );

    expect({ first, rest, cancelled: cancelled?.name }).toEqual({
        first: "first",
        rest: ["AbortError", "stopped"],
        cancelled: "AbortError",
    });
});

test("cut bodies at link cuts", async () => {
    // echo the uploaded body, then keep the response open for a chunk after it
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    simulation.network.server("server").http({
        hostname: "stream.test",
        port: 443,
        fetch: async (request) => {
            const uploaded = await request.text();

            return new Response(
                new ReadableStream<Uint8Array>({
                    start: (controller) => {
                        controller.enqueue(new TextEncoder().encode(uploaded));
                        streams.push(controller);
                    },
                }),
            );
        },
    });

    // read the echo, then cut the link and send a second chunk
    const { network } = simulation.environment("client");
    const response = await network.fetch(
        new Request("https://stream.test/", { method: "POST", body: "uploaded" }),
    );
    const reader = present(response.body, "the streamed body").getReader();
    const echo = new TextDecoder().decode((await reader.read()).value);
    simulation.network.partition("client", "server");
    present(streams[0], "the response stream").enqueue(new TextEncoder().encode("second"));
    const rest = await reader.read().then(
        () => "read",
        (error: Error) => [error.name, error.message],
    );

    expect({ echo, rest }).toEqual({
        echo: "uploaded",
        rest: ["TypeError", "the body from server to client was cut off"],
    });
});

test("publish node listeners", async () => {
    // publish a node's listener, answering each request with its path
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const published = simulation.network.publish("server", {
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => new Response(new URL(request.url).pathname),
    });

    // call it from the host at its host address, and from another node at its world address
    const fromHost = await simulation.scheduler.waitUntil(
        new BunNetwork({})
            .fetch(new Request(new URL("/host", published.hostUrl)))
            .then((response) => response.text()),
    );
    const { network } = simulation.environment("client");
    const fromNode = await network
        .fetch(new Request(new URL("/node", published.url)))
        .then((response) => response.text());
    await published.stop(true);

    expect({ fromHost, fromNode, world: published.url.port }).toEqual({
        fromHost: "/host",
        fromNode: "/node",
        world: "49152",
    });
});

/** Read a stall's message for a short or long operation, without milliseconds or call sites. */
async function stallOf(length: "short" | "long") {
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        stallTimeout: 50,
        longStallTimeout: 80,
    });
    const never = new Promise<void>(() => {});
    void (length === "short"
        ? simulation.scheduler.run(() => never)
        : simulation.scheduler.waitUntil(never));
    const message = await simulation.sleep(1000).then(
        () => "settled",
        (error: Error) => error.message,
    );
    const [heading = "", ...items] = message.split("\n");

    return [heading.replace(/\d+ ms/u, "N ms"), items.map((item) => item.split(" ").slice(0, 2))];
}

test("refuse stalled operations", async () => {
    // refuse a short and a long stall
    expect([await stallOf("short"), await stallOf("long")]).toEqual([
        [
            "work stayed in flight for N ms without settling, 1 of 1 real work running (1 short):",
            [["operation", "running"]],
        ],
        [
            "work stayed in flight for N ms without settling, 0 of 1 real work running (0 short):",
            [["operation", "running"]],
        ],
    ]);
});

test("refuse nested world work", async () => {
    // begin world work inside a waited long operation, and inside a run one after a host turn
    const simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const { scheduler } = simulation;
    const waited = await scheduler.waitUntil(
        Promise.resolve().then(() => scheduler.task(() => Promise.resolve("waited"))),
    );
    const operation = await scheduler
        .run(() => Promise.resolve().then(() => scheduler.task(() => Promise.resolve("operation"))))
        .then(
            (value) => value,
            (error: Error) => {
                const { world, operation: started } = Refusal.parse(error.cause);

                return [error.message, { world: typeof world, isOperationSited: started !== "" }];
            },
        );

    // read the refusal and the sites it began at, and the failed world refusing its disposal
    const disposed = await simulation[Symbol.asyncDispose]().then(
        () => "disposed",
        (error: Error) => error.message,
    );
    const message =
        "world work began inside an operation, which keeps the world's time until it settles: wait for the real work with waitUntil";
    expect({ waited, operation, disposed }).toEqual({
        waited: "waited",
        operation: [message, { world: "string", isOperationSited: true }],
        disposed: message,
    });
});

test("reject work in flight once the world fails", async () => {
    // start a world task and an operation that never settle, then fail the world
    const simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const { scheduler } = simulation;
    const task = settled(scheduler.task(() => Promise.withResolvers<never>().promise));
    const operation = settled(scheduler.run(() => Promise.withResolvers<never>().promise));
    scheduler.fail(new Error("the world failed"));

    // reject both waiters with the world's failure, listing both as still running
    expect({
        task: await task,
        operation: await operation,
        pending: scheduler.pending().length,
    }).toEqual({ task: "the world failed", operation: "the world failed", pending: 2 });
});

test("reject throwing starts", async () => {
    // start a world task and an operation that throw at once
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { scheduler } = simulation;
    const thrown = (kind: "task" | "operation") =>
        (kind === "task"
            ? scheduler.task(() => throwRefused(kind))
            : scheduler.run(() => throwRefused(kind))
        ).then(
            () => "settled",
            (error: Error) => error.message,
        );

    expect([await thrown("task"), await thrown("operation")]).toEqual([
        "task refused",
        "operation refused",
    ]);
});

test("complete operations in order", async () => {
    // run two short operations settling in reverse, beside a long one that stays running
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        isTracing: true,
    });
    const { scheduler } = simulation;
    const order: string[] = [];
    const settle = (name: string, after: number) =>
        scheduler.run(() =>
            new Promise<void>((resolve) => {
                setTimeout(resolve, after);
            }).then(() => order.push(name)),
        );
    const long = Promise.withResolvers<void>();
    void scheduler.waitUntil(long.promise);
    const [first, second] = [settle("first", 20), settle("second", 1)];
    const completed: string[] = [];
    void first.then(() => completed.push("first"));
    void second.then(() => completed.push("second"));
    while (completed.length < 2) {
        await new Promise<void>((resolve) => {
            setTimeout(resolve, 5);
        });
    }
    const pending = scheduler.pending().map((line) => line.split(" ").slice(0, 2));
    long.resolve();
    await simulation.idle();

    // settle on the host in reverse, complete in begin order unheld by the long one, then the long one
    const completions = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.simulation.completion")
        .map((record) => [
            record.attributes["destack.simulation.order"],
            record.attributes["destack.simulation.queue"],
        ]);
    expect({ order, completed, pending, completions }).toEqual({
        order: ["second", "first"],
        completed: ["first", "second"],
        pending: [["operation", "running"]],
        completions: [
            [0, "short"],
            [1, "short"],
            [0, "long"],
        ],
    });
});

test("complete a settled short operation a later one waits on", async () => {
    // begin a short operation, then one the host settles only once the world saw the first complete
    await using simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const { scheduler } = simulation;
    const released = Promise.withResolvers<void>();
    const first = scheduler.run(async () => "first");
    const second = scheduler.run(async () => {
        await released.promise;

        return "second";
    });
    const completed = first.then((value) => {
        released.resolve();

        return value;
    });

    // complete both, the first before the second settles, as a lock held until a commit does
    expect(await simulation.wait(Promise.all([completed, second]))).toEqual(["first", "second"]);
});

test("complete long operations one per idle in begin order", async () => {
    // begin two long operations, then settle them on the host in reverse
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        isTracing: true,
    });
    const { scheduler } = simulation;
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const completed: string[] = [];
    void scheduler.waitUntil(first.promise).then(() => completed.push("first"));
    void scheduler.waitUntil(second.promise).then(() => completed.push("second"));
    second.resolve();
    first.resolve();
    await simulation.idle();

    // complete the first, then the second, each alone
    const completions = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.simulation.completion")
        .map((record) => [
            record.attributes["destack.simulation.order"],
            record.attributes["destack.simulation.queue"],
        ]);
    expect({ completed, completions }).toEqual({
        completed: ["first", "second"],
        completions: [
            [0, "long"],
            [1, "long"],
        ],
    });
});

test("complete later long operations while an unordered one waits on them", async () => {
    // hold an unordered operation until a later long one completes, as a child's exit waits on its read
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        isTracing: true,
    });
    const { scheduler } = simulation;
    const read = Promise.withResolvers<void>();
    const completed: string[] = [];
    void scheduler
        .waitUntil(read.promise, { isOrdered: false })
        .then(() => completed.push("exited"));
    void scheduler
        .waitUntil(Promise.resolve())
        .then(() => completed.push("read"))
        .then(() => read.resolve());
    await simulation.idle();

    // complete the later long one first, then the unordered one, each first of its kind
    const completions = simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.simulation.completion")
        .map((record) => [
            record.attributes["destack.simulation.queue"],
            record.attributes["destack.simulation.order"],
        ]);
    expect({ completed, completions }).toEqual({
        completed: ["read", "exited"],
        completions: [
            ["long", 0],
            ["unordered", 0],
        ],
    });
});

test("leave service children untracked", async () => {
    // spawn a sleeping child as a service, then sleep a simulated minute
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { process, clock } = simulation.environment("node");
    const child = process.spawn(["/bin/sleep", "5"], { isService: true });
    const during = simulation.scheduler.inFlight;
    await simulation.wait(clock.sleep(60_000));
    const moved = clock.now() - START;
    child.kill("SIGKILL");
    await child.exited;

    expect({ during, moved }).toEqual({ during: 0, moved: 60_000 });
});

test("kill a node's children once the world ends", async () => {
    // spawn a long child and read its output, which never comes
    const simulation = new Simulation({ ...testSimulationOptions(), seed: 1, start: START });
    const child = simulation.environment("node").process.spawn(["/bin/sleep", "60"]);
    const read = child.stdout.getReader().read();

    // end the world without killing the child, then read how it exited
    await simulation[Symbol.asyncDispose]();
    const [code, output] = await Promise.all([child.exited, read]);

    expect({ code, signal: child.signal, output }).toEqual({
        code: 137,
        signal: "SIGKILL",
        output: { done: true, value: undefined },
    });
});

test("restore with skew and files", async () => {
    // restore a skewed memory world, and write a file in the restored one
    const options = {
        ...testSimulationOptions(),
        files: "memory",
        skew: { offset: 100, drift: 0 },
    } as const;
    await using simulation = new Simulation({ ...options, seed: 1, start: START });
    await using restored = Simulation.restore(
        await simulation.image(simulation.root),
        "branch",
        options,
    );
    const { files } = restored.environment("node");
    await files.writeTextFile("note.txt", "in the restored world");

    // read it in the restored world, find it nowhere on the host, and bump the restored world's skewed node
    const read = await files.readTextFile("note.txt");
    const isOnHost = await new BunFileSystem().exists(join(restored.root, "note.txt"));
    restored.bump("node", 10);

    expect({ read, isOnHost }).toEqual({ read: "in the restored world", isOnHost: false });
});

test("record shared steps", async () => {
    // take each step on a skewed world with two nodes
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        isTracing: true,
        skew: { offset: 0, drift: 0 },
    });
    simulation.environment("left");
    simulation.environment("right");
    const steps: SimulationStep[] = [
        { partition: ["left", "right"] },
        { heal: ["left", "right"] },
        { isolate: "left" },
        { rejoin: "left" },
        { degrade: { drop: 0.5, delay: { least: 1, most: 2 } } },
        { bump: { node: "right", milliseconds: -5 } },
        { crash: "right" },
        { wait: 1000 },
        { jump: 60_000 },
    ];
    for (const step of steps) {
        await simulation.take(step);
    }

    // record one event per step at the time it was taken
    const events = simulation.telemetry.logs.map((record) => [
        record.eventName?.replace("destack.simulation.", ""),
        record.hrTime[0] * 1000 + record.hrTime[1] / 1_000_000 - START,
    ]);
    expect(events).toEqual([
        ["partition", 0],
        ["heal", 0],
        ["partition", 0],
        ["heal", 0],
        ["degrade", 0],
        ["bump", 0],
        ["crash", 0],
        ["timer", 1000],
        ["jump", 61_000],
    ]);
});

test("read drifted time", async () => {
    // drift a node's clock, then read its time after an odd stretch of world time
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 3,
        start: START,
        skew: { offset: 0, drift: 100 },
    });
    const { clock } = simulation.environment("node");
    await simulation.take({ jump: 1_234_567 });

    expect(Number.isInteger(clock.now())).toBe(true);
});

test("release a crashed node's resources", async () => {
    // start a child, a worker and a lock on a node, then crash it
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
        files: "memory",
    });
    simulation.workers.define(new URL("https://app.test/idle.worker.js"), () => {});
    const node = simulation.environment("node");
    const child = node.process.spawn(["/bin/sleep", "5"], { isService: true });
    const idle = new URL("https://app.test/idle.worker.js");
    const worker = node.workers.start((Worker) => new Worker(idle, { type: "module" }));
    const answers: unknown[] = [];
    worker.addEventListener("message", (event) => answers.push(event.data));
    await node.files.lock("/lock", "exclusive");
    simulation.node("node").crash();

    // end the child, take the lock from another node, and deliver nothing from the worker
    const code = await child.exited;
    const other = await simulation.environment("other").files.tryLock("/lock", "exclusive");
    worker.postMessage("after the crash");
    await simulation.idle();

    expect({ code, isLocked: other !== undefined, answers }).toEqual({
        code: 137,
        isLocked: true,
        answers: [],
    });
});

test("run timers in start order", async () => {
    // start a zero-delay timer and an overflowing one after two later ones, and many sleeps of seeded delays
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 3,
        start: START,
    });
    const { clock, random } = simulation;
    const order: string[] = [];
    clock.setTimeout(() => order.push("later first"), 10);
    clock.setTimeout(() => order.push("zero"), 0);
    clock.setTimeout(() => order.push("later second"), 10);
    clock.setTimeout(() => order.push("overflow"), LONGEST_DELAY + 1);
    const released: [number, number][] = [];
    const delays = Array.from({ length: 2000 }, () => Random.int(random, 50));
    for (const [index, delay] of delays.entries()) {
        void clock.sleep(delay + 1).then(() => released.push([delay + 1, index]));
    }
    await simulation.run(START + 100);

    // release every wait by deadline, ties in start order
    const expected = delays
        .map((delay, index): [number, number] => [delay + 1, index])
        .toSorted(
            ([left, leftIndex], [right, rightIndex]) => left - right || leftIndex - rightIndex,
        );
    expect({ order, isOrdered: JSON.stringify(released) === JSON.stringify(expected) }).toEqual({
        order: ["zero", "overflow", "later first", "later second"],
        isOrdered: true,
    });
});

test("decode gzip like Bun", async () => {
    // serve one gzip-encoded body
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const encoded = await new Response(
        new Blob(["stored"]).stream().pipeThrough(new CompressionStream("gzip")),
    ).bytes();
    simulation.network.server("server").http({
        hostname: "files.test",
        port: 443,
        fetch: () => new Response(encoded, { headers: { "content-encoding": "gzip" } }),
    });
    const { network } = simulation.environment("client");

    // fetch it decoded with its headers kept, then as stored
    const decoded = await network.fetch(new Request("https://files.test/"));
    const stored = await network.fetch(new Request("https://files.test/"), { decompress: false });

    expect({
        decoded: [await decoded.text(), decoded.headers.get("content-encoding")],
        stored: [(await stored.bytes()).length, stored.headers.get("content-encoding")],
    }).toEqual({ decoded: ["stored", "gzip"], stored: [encoded.length, "gzip"] });
});

test("answer idle and wait", async () => {
    // chain zero-delay timers around host work at the start, beside a timer a second out
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock } = simulation;
    let done: number | undefined;
    void (async () => {
        await clock.sleep(0);
        await simulation.scheduler.run(
            () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 5);
                }),
        );
        await clock.sleep(0);
        done = clock.now() - START;
    })();
    let isFired = false;
    void clock.sleep(1000).then(() => (isFired = true));

    // answer at the start once the chain settled, then at the timer
    await simulation.idle();
    const first = { done, now: clock.now() - START };
    await simulation.until(() => isFired);

    expect([first, clock.now() - START]).toEqual([{ done: 0, now: 0 }, 1000]);
});

/** Race workers on hashing, files and timers, and return the order their rounds finished in. */
async function race(simulation: Simulation): Promise<string[]> {
    // give each worker its own file under the world's root
    const { crypto, files, clock } = simulation.environment("node");
    const finished: string[] = [];
    const worker = async (index: number) => {
        const path = join(simulation.root, `worker-${index}`);
        for (let round = 0; round < ROUNDS; round += 1) {
            // hash a buffer whose size differs by worker, so the host finishes them out of order
            const data = new Uint8Array((index + 1) * 64 * 1024).fill(round);
            const digest = new Uint8Array(await crypto.digest("SHA-256", data));

            // write and read the digest back, then wait a timer
            await files.writeFile(path, digest);
            await files.readFile(path);
            await clock.sleep(1 + ((index * round) % 3));
            finished.push(`${index}.${round}`);
        }
    };

    // run every worker to the end on the world's loop
    await simulation.wait(
        Promise.all(Array.from({ length: WORKERS }, (_, index) => worker(index))),
    );

    return finished;
}

test("replay racing host work", async () => {
    // run the same seed and work twice
    await using first = new Simulation({ ...testSimulationOptions(), seed: 7, start: START });
    await using second = new Simulation({ ...testSimulationOptions(), seed: 7, start: START });
    const runs = [await race(first), await race(second)];

    // expect the same interleaving, and the same events behind it
    expect(runs[1]).toEqual(runs[0]);
    expect(second.fingerprint).toBe(first.fingerprint);
});

/** Play a timer in a world, its host skipping a read when cached, reading its fingerprint. */
async function playTimer(isCached: boolean, wait: number) {
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 3,
        start: START,
    });
    const { clock, scheduler } = simulation.environment("node");
    if (!isCached) {
        await scheduler.run(async () => "read");
    }
    await simulation.wait(clock.sleep(wait));

    return simulation.fingerprint;
}

test("keep fingerprints across warm caches", async () => {
    // play a timer twice, the second play's host skipping the read the first one made
    const [cold, warm, later] = [
        await playTimer(false, 1000),
        await playTimer(true, 1000),
        await playTimer(true, 2000),
    ];

    // equal across the host's work, different for another timer
    expect({ isEqual: warm === cold, isOther: later !== warm }).toEqual({
        isEqual: true,
        isOther: true,
    });
});

/** Connect to a socket the host names at random, reading the world's root and fingerprint. */
async function playSocket() {
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 3,
        start: START,
    });
    const name = crypto.getRandomValues(new Uint8Array(SOCKET_NAME_BYTES)).toHex();
    const unix = join(simulation.root, `${name}.sock`);
    await simulation.network.server("database").socket({ unix, accept: () => undefined });
    const socket = simulation.environment("app").network.connect({ unix });
    await simulation.wait(socket.opened);
    await socket.close();

    return { root: simulation.root, fingerprint: simulation.fingerprint };
}

test("keep fingerprints across host sockets", async () => {
    // connect to a socket the host names at random under each play's random root
    const [first, second] = [await playSocket(), await playSocket()];

    // expect two roots and one fingerprint
    expect({
        isOtherRoot: first.root !== second.root,
        isEqual: first.fingerprint === second.fingerprint,
    }).toEqual({
        isOtherRoot: true,
        isEqual: true,
    });
});

test("wake due timers once on jump", async () => {
    // keep a timer every minute, then jump an hour
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock } = simulation.environment("node");
    const fired: number[] = [];
    void (async () => {
        for (;;) {
            await clock.sleep(60_000);
            fired.push(clock.now() - START);
        }
    })();
    await simulation.jump(START + 3_600_000);

    // expect one firing at the jump's time, and none in between
    expect(fired).toEqual([3_600_000]);
});

test("order a completed command", async () => {
    // begin a slow operation, then run a quick real command with its input
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { process } = simulation.environment("node");
    const answered: string[] = [];
    const slow = simulation.scheduler
        .run(
            () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 50);
                }),
        )
        .then(() => answered.push("slow"));
    const command = process
        .run(["/bin/cat"], { input: "echoed" })
        .then((output) => answered.push(new TextDecoder().decode(output.stdout)));
    await Promise.all([slow, command]);

    // answer the command after the operation begun before it, though it settled first
    expect(answered).toEqual(["slow", "echoed"]);
});

/** Throw a work kind's refusal at once, before any promise. */
function throwRefused(kind: string): never {
    throw new Error(`${kind} refused`);
}

test("run real work within an operation", async () => {
    // begin an operation whose own short and waited operations settle inside it
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { scheduler } = simulation;
    const whole = await scheduler.run(async () => {
        const inner = await scheduler.run(() => Promise.resolve("inner"));
        const lived = await scheduler.waitUntil(Promise.resolve("lived"));

        return [inner, lived];
    });

    // complete it with its parts, nothing left in flight
    expect({ whole, inFlight: scheduler.inFlight }).toEqual({
        whole: ["inner", "lived"],
        inFlight: 0,
    });
});

test("stream the world's events under the telemetry tree", async () => {
    // run one short operation in a world streaming its records as a tree at debug
    const lines: string[] = [];
    const stderr = {
        write: async (chunk: string | Uint8Array) => {
            lines.push(String(chunk));
        },
        writeSync: (chunk: string | Uint8Array) => {
            lines.push(String(chunk));
        },
        onFailure: () => ({ [Symbol.dispose]: () => {} }),
        isTerminal: false,
        columns: undefined,
        rows: undefined,
    };
    const variables = { DESTACK_TELEMETRY: "tree", DESTACK_LOG_LEVEL: "debug" };
    await using simulation = new Simulation({
        ...SimulationOptions.of({ variables, stderr }, new BunSimulationRuntime()),
        seed: 3,
        start: START,
    });
    await simulation.wait(simulation.scheduler.run(async () => {}));

    // expect the operation's completion as a debug line
    expect(lines.filter((line) => line.includes("destack.simulation.completion"))).toEqual([
        "00:00:00.000 DEBUG destack.simulation.completion destack.simulation.order=0 destack.simulation.queue=short destack.simulation.draws=0\n",
    ]);
});

/** Record when the world sees each operation and timer settle, with or without jitter. */
async function timeline(isJittered: boolean) {
    // run operations settling in reverse, a waited one and timers
    const variables = isJittered ? { DESTACK_SIMULATION_JITTER: "1" } : {};
    const host = testHost();
    await using simulation = new Simulation({
        ...SimulationOptions.of(
            { variables, stderr: host.process.stderr },
            new BunSimulationRuntime(),
        ),
        seed: 3,
        start: START,
    });
    const { clock, scheduler } = simulation;
    const seen: string[] = [];
    const note = (name: string) => seen.push(`${name}@${clock.now() - START}`);
    const real = (name: string, after: number) =>
        scheduler
            .run(
                () =>
                    new Promise<void>((resolve) => {
                        setTimeout(resolve, after);
                    }),
            )
            .then(() => note(name));
    await simulation.wait(
        Promise.all([
            real("slow", 6),
            real("quick", 0),
            scheduler.waitUntil(Promise.resolve()).then(() => note("waited")),
            clock.sleep(5).then(() => note("timer")),
        ]),
    );

    return seen;
}

test("observe one timeline with jitter", async () => {
    // see each in the same order at the same simulated times either way
    expect(await timeline(true)).toEqual(await timeline(false));
});

test("schedule late callbacks as world work", async () => {
    // register a timer inside an operation, firing after the operation settled
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock, scheduler } = simulation;
    let late: Promise<string> | undefined;
    await scheduler.run(async () => {
        late = clock.sleep(10).then(() => scheduler.task(() => Promise.resolve("late")));
    });
    await simulation.idle();

    // run the late world work, as the operation it began in has ended
    expect(await simulation.wait(present(late, "the late work"))).toBe("late");
});

test("finish native body reads first", async () => {
    // begin an operation settling at once beside world work reading bodies natively
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { scheduler } = simulation;
    const seen: string[] = [];
    const completed = scheduler.run(() => Promise.resolve()).then(() => seen.push("operation"));
    const handled = scheduler.task(async () => {
        const text = await new Response("body").text();
        const bytes = await new Blob([text]).bytes();
        seen.push(`handler ${bytes.length}`);
    });
    await Promise.all([completed, handled]);

    // complete the operation only once the world rested, after the native reads settled
    expect(seen).toEqual(["handler 4", "operation"]);
});

test("complete long after short operations", async () => {
    // begin a slow short operation, then a long one settling at once
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { scheduler } = simulation;
    const seen: string[] = [];
    const operation = scheduler
        .run(
            () =>
                new Promise<void>((resolve) => {
                    setTimeout(resolve, 20);
                }),
        )
        .then(() => seen.push("operation"));
    const long = scheduler.waitUntil(Promise.resolve()).then(() => seen.push("long"));
    await Promise.all([operation, long]);

    // complete the long one once no short one is left uncompleted
    expect(seen).toEqual(["operation", "long"]);
});

test("freeze time while the driver works", async () => {
    // begin a sleep, then let real time pass without waiting on the world
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
    const { clock } = simulation;
    const slept = clock.sleep(1000);
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
    });
    const still = clock.now() - START;

    // move time to the sleep's end once the driver waits on it
    await simulation.wait(slept);

    expect([still, clock.now() - START]).toEqual([0, 1000]);
});

/** The simulations' start: 2026-10-24 at midnight UTC. */
const ENVIRONMENT_START = Date.UTC(2026, 9, 24);

test("write files without moving the clock", async () => {
    // write a file in a temporary directory while a later timer waits
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { files } = simulation.environment("host");
    void simulation.clock.sleep(1);
    let directory = "";
    const writing = files.makeTemporaryDirectory("notes-").then(async (made) => {
        await files.writeTextFile(join(made, "today.md"), "plans");
        directory = made;
    });
    await simulation.until(() => directory !== "");
    await writing;
    const writtenAt = simulation.clock.now();

    // read it through the files and on the host, then dispose the world
    const text = await files.readTextFile(join(directory, "today.md"));
    const host = await readFile(join(directory, "today.md"), "utf8");
    const entries = await files.readDirectory(directory);
    await simulation[Symbol.asyncDispose]();

    // hold time at the start until the write settled, and leave no files behind
    expect({
        writtenAt,
        directory: relative(simulation.root, directory),
        text,
        host,
        entries,
        isRemoved: !existsSync(simulation.root),
    }).toEqual({
        writtenAt: ENVIRONMENT_START,
        directory: "notes-dhgozk",
        text: "plans",
        host: "plans",
        entries: [{ name: "today.md", kind: "file" }],
        isRemoved: true,
    });
});

test("spawn tracked children", async () => {
    // spawn a shell printing its variable and working directory in a temporary directory
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
        process: {
            arguments: [],
            variables: { GREETING: "hello" },
            workingDirectory: "/",
            id: 1,
            userId: 501,
            executable: "/usr/local/bin/bun",
            script: "/Users/ada/main.ts",
            runtime: { revision: "0".repeat(40), isStandalone: false },
        },
    });
    const node = simulation.environment("host");
    const workingDirectory = await node.files.makeTemporaryDirectory("work-");
    const child = node.process.spawn(["/bin/sh", "-c", 'printf "$GREETING from $PWD"'], {
        workingDirectory,
    });
    const during = simulation.scheduler.inFlight;

    // read its output and exit code, its lifetime no longer in flight afterwards
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const after = simulation.scheduler.inFlight;

    expect({ during, after, output, code }).toEqual({
        during: 1,
        after: 0,
        output: `hello from ${workingDirectory}`,
        code: 0,
    });
});

test("accept cross-node requests", async () => {
    // serve a request and accept a TCP connection on the host
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const host = simulation.environment("host");
    const listener = host.server.http({
        hostname: "notes.test",
        port: 443,
        fetch: (request) => new Response(`accepted ${new URL(request.url).pathname}`),
    });
    const accepted: string[] = [];
    const tcp = await host.server.socket({
        hostname: "mail.test",
        port: 25,
        accept: () => accepted.push("mail"),
    });

    // reach both from the client
    const client = simulation.environment("client").network;
    const response = await client.fetch(new Request("https://notes.test/today"));
    const socket = client.connect({ hostname: "mail.test", port: 25 });
    await socket.opened;

    expect({
        url: listener.url.href,
        body: await response.text(),
        address: tcp.address,
        accepted,
    }).toEqual({
        url: "http://notes.test:443/",
        body: "accepted /today",
        address: { hostname: "mail.test", port: 25 },
        accepted: ["mail"],
    });
});

test("read process and machine", async () => {
    // give a node its process and machine
    const host = {
        os: "darwin",
        architecture: "arm64",
        version: "24.1.0",
        hostname: "laptop",
        home: "/Users/ada",
    } as const;
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
        process: {
            arguments: ["sync", "--watch"],
            variables: { DESTACK_HOME: "/Users/ada/.destack" },
            workingDirectory: "/Users/ada",
            id: 42,
            userId: 501,
            executable: "/usr/local/bin/destack",
            script: "/Applications/Destack.app/Contents/Resources/program/destack.js",
            runtime: { revision: "a".repeat(40), isStandalone: true },
        },
        host,
    });
    const node = simulation.environment("laptop");

    expect({
        host: { ...node.host, load: node.host.load() },
        arguments: node.process.arguments,
        variables: node.process.variables,
        workingDirectory: node.process.workingDirectory,
        id: node.process.id,
        userId: node.process.userId,
        executable: node.process.executable,
        script: node.process.script,
        missing: [
            node.process.which("destack-missing-command"),
            await node.process.hasLibrary("libdestack-missing.so"),
        ],
        runtime: node.process.runtime,
    }).toEqual({
        // take the rest from the simulated host
        host: { ...host, processor: "simulation", processors: 1, memory: 2 ** 30, load: [0, 0, 0] },
        arguments: ["sync", "--watch"],
        variables: { DESTACK_HOME: "/Users/ada/.destack" },
        workingDirectory: "/Users/ada",
        id: 42,
        userId: 501,
        executable: "/usr/local/bin/destack",
        script: "/Applications/Destack.app/Contents/Resources/program/destack.js",
        missing: [undefined, false],
        runtime: { revision: "a".repeat(40), isStandalone: true },
    });
});

test("count WebCrypto on the clock", async () => {
    // digest, reading the work in flight at once and once it settled
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const subtle = simulation.environment("host").crypto;
    const digest = subtle.digest("SHA-256", new Uint8Array(4));
    const during = simulation.scheduler.inFlight;
    const bytes = (await digest).byteLength;

    expect({
        during,
        bytes,
        after: simulation.scheduler.inFlight,
        settled: simulation.scheduler.settled,
        isPatched: Object.hasOwn(crypto.subtle, "digest"),
    }).toEqual({ during: 1, bytes: 32, after: 0, settled: 1, isPatched: false });
});

test.each(["gzip", "zstd"] as const)("compress %s without moving time", async (format) => {
    // compress a text and decompress it again through a node's compression
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { compression } = simulation.environment("host");
    const text = "plans for today, plans for tomorrow";
    const compressed = new Blob([text]).stream().pipeThrough(compression.compress(format));
    const restored = await new Response(
        compressed.pipeThrough(compression.decompress(format)),
    ).text();

    expect({
        restored,
        at: simulation.clock.now(),
        inFlight: simulation.scheduler.inFlight,
    }).toEqual({
        restored: text,
        at: ENVIRONMENT_START,
        inFlight: 0,
    });
});

test("record spans in fixed locale", async () => {
    // emit a span and a log record from a node, and format the world's start
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
        timeZone: "Europe/Zurich",
    });
    const node = simulation.environment("host");
    node.telemetry.tracers.getTracer("notes").startSpan("open").end();
    node.telemetry.loggers.getLogger("notes").emit({ eventName: "note.open", body: "today" });
    const formatted = new Date(ENVIRONMENT_START).toLocaleString(node.locale, {
        timeZone: node.timeZone,
    });

    expect({
        spans: simulation.telemetry.spans.map((span) => [
            span.instrumentationScope.name,
            span.name,
        ]),
        logs: simulation.telemetry.logs.map((record) => [record.eventName, record.body]),
        formatted,
    }).toEqual({
        spans: [["notes", "open"]],
        logs: [["note.open", "today"]],
        formatted: "10/24/2026, 2:00:00 AM",
    });
});

test("spawn a detached child", async () => {
    // start a sleeping child detached, and read its process group
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { process } = simulation.environment("host");
    const child = process.spawn(["/bin/sleep", "5"], { isDetached: true });
    const reading = process.spawn(["/bin/ps", "-o", "pgid=", "-p", String(child.id)]);
    const group = Number((await new Response(reading.stdout).text()).trim());
    const output = await new Response(child.stdout).text();
    child.kill();

    expect({ group: group === child.id, output }).toEqual({ group: true, output: "" });
});

test("kill a detached process group", async () => {
    // start a sleeping child in its own group, then kill the group
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { process } = simulation.environment("host");
    const child = process.spawn(["/bin/sleep", "5"], { isDetached: true });
    const running = child.signal;
    process.kill(-child.id, "SIGKILL");
    const code = await child.exited;

    // refuse a signal to the ended group, and to a process the node did not start
    const ended = await refusal(() => process.kill(-child.id, "SIGKILL"));
    const foreign = await refusal(() => process.kill(2, "SIGTERM"));

    expect({ running, code, signal: child.signal, ended, foreign }).toEqual({
        running: undefined,
        code: 137,
        signal: "SIGKILL",
        ended: [
            "NOT_FOUND",
            "PROCESS_NOT_FOUND",
            `process '${-child.id}' not found: it is not this node or a running child`,
        ],
        foreign: [
            "NOT_FOUND",
            "PROCESS_NOT_FOUND",
            "process '2' not found: it is not this node or a running child",
        ],
    });
});

test("append detached output privately", async () => {
    // run a detached shell writing a line to each of its outputs, both into one log file
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { files, process } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("log-");
    const log = join(directory, "child.log");
    const child = process.spawn(["/bin/sh", "-c", "echo out; echo error >&2"], {
        isDetached: true,
        stdout: { file: log },
        stderr: { file: log },
    });
    const code = await child.exited;

    expect({
        code,
        text: await files.readTextFile(log),
        mode: (await files.stat(log)).mode & 0o777,
    }).toEqual({ code: 0, text: "out\nerror\n", mode: 0o600 });
});

test("hash streams on the clock", async () => {
    // hash three chunks and their joined bytes with a node's crypto and the system's
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: ENVIRONMENT_START,
    });
    const { crypto } = simulation.environment("host");
    const whole = new TextEncoder().encode("hash these chunks");

    expect({
        native: hex(await crypto.digest("SHA-256", stream())),
        gathered: hex(await Crypto.system.digest("SHA-256", stream())),
        whole: hex(await crypto.digest("SHA-256", whole)),
        refused: await crypto.digest("MD5", stream()).catch((error: unknown) => String(error)),
    }).toEqual({
        native: hex(await Crypto.system.digest("SHA-256", whole)),
        gathered: hex(await Crypto.system.digest("SHA-256", whole)),
        whole: hex(await Crypto.system.digest("SHA-256", whole)),
        refused: "TypeError: cannot hash with 'MD5'",
    });
});

/** Stream "hash these chunks" in three chunks. */
async function* stream(): AsyncGenerator<Uint8Array> {
    for (const text of ["hash ", "these ", "chunks"]) {
        yield new TextEncoder().encode(text);
    }
}

/** Write a digest as hexadecimal. */
function hex(digest: ArrayBuffer): string {
    return new Uint8Array(digest).toHex();
}

/** Read how work settled: "settled", else its failure's message. */
function settled(waited: Promise<unknown>): Promise<string> {
    return waited.then(
        () => "settled",
        (error: Error) => error.message,
    );
}
