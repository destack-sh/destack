import { expect, test } from "@destack/test";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "../test/index.ts";
import { DeviceElection } from "./election.ts";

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
