import { type JsonObject, schema } from "@destack/schema";
import { ENGINE } from "@destack/db";
import { expect, onTestFinished, test } from "@destack/test";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "../test/index.ts";
import { ObjectError } from "../error/index.ts";
import type { SimulatedBrowserEnvironment } from "@destack/environment/browser/simulation";
import { ObjectChannel } from "../replica/channel.ts";
import { ObjectChannelServer } from "../replica/server.ts";
import { ObjectSync } from "../replica/remote.ts";
import { broadcastChannel } from "@destack/db/channel";
import { Observable } from "./observable.ts";
import { type BrowserTabWorker, DeviceElection } from "./election.ts";

/** The module the world defines the device worker's body for. */
const DEVICE = new URL("https://app.test/device.worker.js");

test("start the worker before persistence", async () => {
    // define a device worker serving at a tab's first request, then closing at its next
    await using simulation = testSimulation();
    const requests: unknown[] = [];
    simulation.workers.define(DEVICE, (scope) => {
        scope.addEventListener("message", (event) => {
            requests.push(event.data);
            scope.postMessage({ kind: requests.length === 1 ? "serving" : "closed" });
        });
    });

    // start it from a tab whose browser prompts the person, who has not answered yet
    const tab = new BrowserSimulation(simulation, { persistentStorage: "prompt" }).environment(
        "tab",
    );
    const stop = await DeviceElection.worker(
        DEVICE,
        "device",
        Promise.resolve({ kind: "open" }),
        tab,
    )(() => undefined, new AbortController().signal);
    await stop();

    // expect the device served the tab's requests, the storage not persisted yet
    expect({ requests, isPersisted: tab.storage.isPersisted }).toEqual({
        requests: [{ kind: "open" }, { kind: "close" }],
        isPersisted: false,
    });
});

test("stop the started worker when its request fails", async () => {
    // define a device worker that notes when it stops
    await using simulation = testSimulation();
    let stopped: AbortSignal | undefined;
    simulation.workers.define(DEVICE, (_scope, _environment, signal) => {
        stopped = signal;
    });

    // start it from a tab whose request fails
    const tab = new BrowserSimulation(simulation, {}).environment("tab");
    const failure = new Error("the session is unavailable");
    const starting = DeviceElection.worker(
        DEVICE,
        "device",
        Promise.reject(failure),
        tab,
    )(() => undefined, new AbortController().signal);

    // expect the request's failure, and the worker stopped
    await expect(starting).rejects.toBe(failure);
    expect(stopped?.aborted).toBe(true);
});

test("fail with a preloaded worker that failed before", async () => {
    // preload a worker whose module did not load
    await using simulation = testSimulation();
    simulation.workers.define(DEVICE, () => undefined);
    const tab = new BrowserSimulation(simulation, {}).environment("tab");
    const thread = tab.workers.start((Worker) => new Worker(DEVICE, { type: "module" }));
    const failures: unknown[] = [];
    const starting = DeviceElection.worker(DEVICE, "device", Promise.resolve({}), tab, () => ({
        thread,
        failure: Promise.resolve({}),
    }))((error) => failures.push(error), new AbortController().signal);

    // expect the start and the page to fail with it
    const failure = ObjectError.of(
        "DATABASE_UNAVAILABLE",
        "database 'device' is unavailable: its worker failed: its module did not load",
        { cause: new Error("its module did not load") },
    );
    await expect(starting).rejects.toEqual(failure);
    expect(failures).toEqual([failure]);
});

test("stop a worker as its page leaves", async () => {
    // define a device worker that serves and never closes, as a page in the browser's cache freezes it
    await using simulation = testSimulation();
    let stopped: AbortSignal | undefined;
    simulation.workers.define(DEVICE, (scope, _environment, signal) => {
        stopped = signal;
        scope.addEventListener("message", () => scope.postMessage({ kind: "serving" }));
    });

    // let a page lead, then leave
    const environment = new BrowserSimulation(simulation).environment("browser");
    const page = DeviceElection.start(
        "notes",
        "build-1",
        DeviceElection.worker(DEVICE, "notes", Promise.resolve({}), environment),
        environment,
    );
    onTestFinished(() => page.close());
    await simulation.idle();
    const isStoppedBefore = stopped?.aborted;
    environment.display.leave();

    // expect the worker to stop at once, with no time for an answer
    expect([isStoppedBefore, stopped?.aborted]).toEqual([false, true]);
});

test("leave a device whose worker fails while it serves", async () => {
    // define a device worker that fails once told to
    await using simulation = testSimulation();
    const failing = Promise.withResolvers<void>();
    simulation.workers.define(DEVICE, (scope) => {
        scope.addEventListener("message", () => {
            scope.postMessage({ kind: "serving" });
            failing.promise.then(
                () => scope.postMessage({ kind: "failed", message: "the outbox broke" }),
                () => undefined,
            );
        });
    });
    const environment = new BrowserSimulation(simulation).environment("browser");
    const stand = () =>
        DeviceElection.start(
            "notes",
            "build-1",
            DeviceElection.worker(DEVICE, "notes", Promise.resolve({}), environment),
            environment,
        );

    // let a page lead, then fail its worker
    const page = stand();
    onTestFinished(() => page.close());
    await simulation.idle();
    failing.resolve();

    // expect the page told why, and the device's lock free again
    await expect(page.failed).rejects.toMatchObject({
        domain: "@destack/object",
        reason: "DATABASE_UNAVAILABLE",
        message: "database 'notes' is unavailable: its worker failed: the outbox broke",
    });
    await environment.locks.request("destack:notes:device", {}, async () => undefined);
});

test("lead on past an uncaught error of a serving worker", async () => {
    // define a device worker that throws once told to, and closes once asked after
    await using simulation = testSimulation();
    const failing = Promise.withResolvers<void>();
    simulation.workers.define(DEVICE, async (scope) => {
        const answers = ["serving", "closed"];
        scope.addEventListener("message", () => scope.postMessage({ kind: answers.shift() }));
        await failing.promise;
        throw new Error("the connection broke");
    });
    const environment = new BrowserSimulation(simulation).environment("browser");
    const page = DeviceElection.start(
        "notes",
        "build-1",
        DeviceElection.worker(DEVICE, "notes", Promise.resolve({}), environment),
        environment,
    );
    onTestFinished(() => page.close());

    // let a page lead, then let its worker throw
    await simulation.idle();
    failing.resolve();
    await simulation.idle();

    // expect the page to hold the device's lock on
    const lock = await environment.locks.request(
        "destack:notes:device",
        { ifAvailable: true },
        async (held) => held,
    );
    expect(lock).toBeNull();
});

test("leave a device for a later page of another build", async () => {
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");

    // start a page that notes its worker's start and stop
    const served: string[] = [];
    const worker =
        (page: string): BrowserTabWorker =>
        async () => {
            served.push(`${page} started`);

            return async () => void served.push(`${page} stopped`);
        };
    const earlier = DeviceElection.start("notes", "build-1", worker("earlier"), environment);
    onTestFinished(() => earlier.close());
    await simulation.sleep(1);

    // open a later page of another build
    const later = DeviceElection.start("notes", "build-2", worker("later"), environment);
    onTestFinished(() => later.close());
    await simulation.idle();

    // expect the earlier page to fail and the later one to lead
    await expect(earlier.failed).rejects.toEqual(
        ObjectError.of(
            "BUILD_CONFLICT",
            "cannot lead device 'notes': a later page runs build 'build-2'",
        ),
    );
    expect(served).toEqual(["earlier started", "earlier stopped", "later started"]);
});

test("leave a device whose worker never starts for a later page", async () => {
    // define a device worker that answers the later page alone
    await using simulation = testSimulation();
    const served: string[] = [];
    simulation.workers.define(DEVICE, (scope, _environment, signal) => {
        const ask = (event: MessageEvent) => {
            const { page } = schema.object({ page: schema.string() }).parse(event.data);
            served.push(`${page} asked`);
            signal.addEventListener("abort", () => served.push(`${page} stopped`));
            if (page === "later") {
                scope.addEventListener("message", () => scope.postMessage({ kind: "closed" }));
                scope.postMessage({ kind: "serving" });
            }
        };
        scope.addEventListener("message", ask, { once: true });
    });
    const environment = new BrowserSimulation(simulation).environment("browser");
    const stand = (page: string, build: string) =>
        DeviceElection.start(
            "notes",
            build,
            DeviceElection.worker(DEVICE, "notes", Promise.resolve({ page }), environment),
            environment,
        );

    // open a page whose worker hangs, then a later page of another build
    const earlier = stand("earlier", "build-1");
    onTestFinished(() => earlier.close());
    await simulation.sleep(1);
    const later = stand("later", "build-2");
    onTestFinished(() => later.close());
    await simulation.idle();

    // expect the hanging worker stopped before the later page's one starts
    expect(served).toEqual(["earlier asked", "earlier stopped", "later asked"]);
});

test("leave a device for the greater build of pages that start at once", async () => {
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");

    // start two pages of different builds at one time
    const lesser = DeviceElection.start(
        "notes",
        "build-1",
        async () => async () => {},
        environment,
    );
    onTestFinished(() => lesser.close());
    const greater = DeviceElection.start(
        "notes",
        "build-2",
        async () => async () => {},
        environment,
    );
    onTestFinished(() => greater.close());
    let isGreaterFailed = false;
    greater.failed.catch(() => void (isGreaterFailed = true));
    await simulation.idle();

    // expect only the lesser build's page to fail
    await expect(lesser.failed).rejects.toEqual(
        ObjectError.of(
            "BUILD_CONFLICT",
            "cannot lead device 'notes': a later page runs build 'build-2'",
        ),
    );
    expect(isGreaterFailed).toBe(false);
});

test("leave a device for a page of a later engine", async () => {
    // start a page, and hear from one of a later engine that started before it
    const { failure, messages, start } = await elect({
        engine: "9999.1.0",
        build: "build-0",
        start: 0,
    });

    // expect the page to yield without an answer
    expect(failure).toEqual(
        ObjectError.of(
            "BUILD_CONFLICT",
            "cannot lead device 'notes': a later page runs build 'build-0'",
        ),
    );
    expect(messages).toEqual([{ engine: ENGINE, build: "build-1", start }]);
});

test("answer a page of an earlier engine", async () => {
    // start a page, and hear from one of an earlier engine that started after it
    const { failure, messages, start } = await elect({
        engine: "2000.1.0",
        build: "build-2",
        start: Number.MAX_SAFE_INTEGER,
    });

    // expect the page to lead on, and to send itself again
    const candidate = { engine: ENGINE, build: "build-1", start };
    expect(failure).toBeUndefined();
    expect(messages).toEqual([candidate, candidate]);
});

test("announce a page to engines before Candidate.engine", async () => {
    // listen as a page of such an engine, which reads a build and a start alone
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const port = environment.broadcast.open("destack:notes:election");
    const messages: unknown[] = [];
    port.on((message) => void messages.push(message));

    // start a page
    const start = environment.clock.now();
    const page = DeviceElection.start("notes", "build-1", async () => async () => {}, environment);
    onTestFinished(() => page.close());
    await simulation.idle();
    port.close();

    expect(messages).toEqual([{ build: "build-1", start }]);
});

/** Start a page, send it another page's message, and list its failure, messages and start. */
async function elect(
    other: JsonObject,
): Promise<{ failure: unknown; messages: unknown[]; start: number }> {
    // listen as the other page
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const port = environment.broadcast.open("destack:notes:candidate");
    const messages: unknown[] = [];
    port.on((message) => void messages.push(message));

    // start the page, then send the message
    const start = environment.clock.now();
    const page = DeviceElection.start("notes", "build-1", async () => async () => {}, environment);
    onTestFinished(() => page.close());
    let failure: unknown;
    page.failed.catch((error: unknown) => void (failure = error));
    await simulation.idle();
    port.send(other);
    await simulation.idle();
    port.close();

    return { failure, messages, start };
}

/** Serve a tab's node without replicas to the parties of the device's channel. */
function serveChannel(tab: string, environment: SimulatedBrowserEnvironment): ObjectChannelServer {
    const remote = new ObjectChannel(
        broadcastChannel("destack:remote", environment),
        tab,
        environment,
    );

    return new ObjectChannelServer(
        broadcastChannel("destack:notes", environment),
        {
            node: {
                $sync: new Observable(ObjectSync.connecting),
                $export: async () => {},
                $packages: [],
            },
            remote,
            replicas: async () => await Promise.reject(new Error("the node reads no replica")),
            ended: async () => await Promise.withResolvers<void>().promise,
        },
        environment,
    );
}

/** Open a browser whose tabs lead a device with noted workers, which answer only when quick. */
function openTabs() {
    const simulation = testSimulation();
    const browsers = new BrowserSimulation(simulation);
    const served: string[] = [];
    const stand = (tab: string, isQuick: boolean) => {
        // note the worker's start and stop, a quick one answering the device's channel
        const environment = browsers.environment(tab);
        const worker: BrowserTabWorker = async () => {
            served.push(`${tab} started`);
            const server = isQuick ? serveChannel(tab, environment) : undefined;

            return async () => {
                await server?.close();
                served.push(`${tab} stopped`);
            };
        };
        const election = DeviceElection.start("notes", "build", worker, environment);
        onTestFinished(() => election.close());

        return { display: environment.display, election };
    };

    return { simulation, served, stand };
}

test("give a device to a visible page whose hidden leader is slow", async () => {
    // hide a leading page whose worker never answers
    const { simulation, served, stand } = openTabs();
    const first = stand("first", false);
    await simulation.sleep(1);
    first.display.turn("hidden");

    // open a visible page, then show and hide the first page again
    stand("second", false);
    await simulation.sleep(999);
    expect(served).toEqual(["first started"]);
    await simulation.sleep(10);
    first.display.turn("visible");
    await simulation.sleep(5000);
    first.display.turn("hidden");
    await simulation.sleep(5000);

    // expect the second page to lead from the end of its patience on
    expect(served).toEqual(["first started", "first stopped", "second started"]);
});

test("leave a device with a hidden leader that answers", async () => {
    // hide a leading page whose worker answers
    const { simulation, served, stand } = openTabs();
    const first = stand("first", true);
    await simulation.sleep(1);
    first.display.turn("hidden");

    // open a visible page, and switch between the two
    const second = stand("second", true);
    for (let turn = 0; turn < 3; turn += 1) {
        await simulation.sleep(5000);
        second.display.turn("hidden");
        first.display.turn("visible");
        await simulation.sleep(5000);
        first.display.turn("hidden");
        second.display.turn("visible");
    }
    await simulation.sleep(5000);
    expect(served).toEqual(["first started"]);
});

test("leave a device with a visible leader", async () => {
    // open two visible pages side by side, whose workers never answer
    const { simulation, served, stand } = openTabs();
    stand("first", false);
    await simulation.sleep(1);
    stand("second", false);
    await simulation.sleep(5000);
    expect(served).toEqual(["first started"]);
});

test("give a free device to a visible page before a hidden one", async () => {
    // wait behind a leading page as a hidden page, then as a visible one
    const { simulation, served, stand } = openTabs();
    const { election } = stand("first", true);
    await simulation.sleep(1);
    stand("hidden", true).display.turn("hidden");
    const visible = stand("visible", true);
    await simulation.sleep(5000);

    // close the leader, then the page after it
    await election.close();
    await simulation.sleep(1);
    expect(served).toEqual(["first started", "first stopped", "visible started"]);
    await visible.election.close();
    await simulation.sleep(1);
    expect(served.slice(3)).toEqual(["visible stopped", "hidden started"]);
});
