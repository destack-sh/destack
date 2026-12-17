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
    )();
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
    const starting = DeviceElection.worker(DEVICE, "device", Promise.reject(failure), tab)();

    // expect the request's failure, and the worker stopped
    await expect(starting).rejects.toBe(failure);
    expect(stopped?.aborted).toBe(true);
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
