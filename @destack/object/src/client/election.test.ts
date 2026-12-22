import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "../test/index.ts";
import { ObjectError } from "../error/index.ts";
import { type BrowserTabWorker, DeviceElection } from "./election.ts";

/** The module the world defines the device worker's body for. */
const DEVICE = new URL("https://app.test/device.worker.js");

test("start the worker before persistence", async () => {
    // define a device worker serving at a tab's first request
    await using simulation = testSimulation();
    const requests: unknown[] = [];
    simulation.workers.define(DEVICE, (scope) => {
        scope.addEventListener("message", (event) => {
            requests.push(event.data);
            scope.postMessage({ kind: "serving" });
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

    // expect the device served the tab's request, the storage not persisted yet
    expect({ requests, isPersisted: tab.storage.isPersisted }).toEqual({
        requests: [{ kind: "open" }],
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
        scope.addEventListener("message", (event) => {
            const { page } = schema.object({ page: schema.string() }).parse(event.data);
            served.push(`${page} asked`);
            signal.addEventListener("abort", () => served.push(`${page} stopped`));
            if (page === "later") {
                scope.postMessage({ kind: "serving" });
            }
        });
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
