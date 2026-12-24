import {
    BrowserSimulation,
    type SimulatedBrowserEnvironment,
} from "@destack/environment/browser/simulation";
import type { Simulation } from "@destack/environment/simulation";
import { join } from "node:path";
import { onTestFinished } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulation, type TestSimulationOptions } from "@destack/test/world";

/** The node the test's tab runs as. */
const TAB_NODE = "tab";

/** The node serving the page's origin. */
const ORIGIN_NODE = "localhost";

/** Vite's path prefix for files outside the package. */
const FILE_SYSTEM_PREFIX = "/@fs/";

/** The running test's world and tab, made on first use and disposed once the test finishes. */
let current:
    | { readonly simulation: Simulation; readonly tab: SimulatedBrowserEnvironment }
    | undefined;

/** Read the running test's simulated browser tab, which the DOM tests render in. */
export function testBrowser(): SimulatedBrowserEnvironment {
    return testWorld().tab;
}

/** Read the running test's world and tab, made with the options of the test's first call. */
export function testWorld(options: TestSimulationOptions = {}): {
    readonly simulation: Simulation;
    readonly tab: SimulatedBrowserEnvironment;
} {
    // make the world and its tab once per test, dropping both once the test finishes
    if (current === undefined) {
        const simulation = testSimulation(options);
        onTestFinished(async () => {
            current = undefined;
            await simulation[Symbol.asyncDispose]();
        });
        current = { simulation, tab: testTab(simulation) };
    }

    return current;
}

/** Open a tab with the page's origin serving the package. */
export function testTab(simulation: Simulation): SimulatedBrowserEnvironment {
    simulation.network.server(ORIGIN_NODE).http({ hostname: "localhost", port: 80, fetch: serve });

    return new BrowserSimulation(simulation).environment(TAB_NODE);
}

/** Serve a package file at its module URL. */
async function serve(request: Request): Promise<Response> {
    // read a package path, or an absolute one under the prefix
    const { files, process } = testHost();
    const path = decodeURIComponent(new URL(request.url).pathname);
    const file = path.startsWith(FILE_SYSTEM_PREFIX)
        ? path.slice(FILE_SYSTEM_PREFIX.length - 1)
        : join(process.workingDirectory, path);

    return (await files.exists(file))
        ? new Response(await files.readFile(file))
        : new Response(null, { status: 404 });
}
