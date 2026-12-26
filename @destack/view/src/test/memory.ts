import { CompilerPool } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/package/toolchain";
import type { TestProject } from "@destack/test";
import { FILES_VARIABLE, OPEN_VARIABLE } from "@destack/test";
import { Watchdog } from "@destack/test/config";
import { testHost } from "@destack/test/host";
import { launchBrowser, ScenarioOrigin } from "../scenario/origin.ts";

export { ScenarioOrigin, ScenarioServer, type ScenarioOriginOptions } from "../scenario/origin.ts";

/** Build the package, serve its scenario page as an origin does, and start Chromium. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // build the package's scenario page, again before each rerun of a watching run
    const host = testHost();
    const isEager = host.process.variables[OPEN_VARIABLE] === "1";
    const started = new AsyncDisposableStack();
    const store = started.use(await testStore());
    const compilers = started.use(
        await CompilerPool.open(store, async () => Toolchain.workspace(), {
            onProgress: (phase) => Watchdog.note(project, `compile:${phase}`),
        }),
    );
    const filters = host.process.variables[FILES_VARIABLE];
    const scenarios = filters === undefined || filters === "" ? undefined : filters.split(",");
    const served = started.use(
        await ScenarioOrigin.open({
            root: project.config.root,
            store,
            compilers,
            environment: host,
            isEager,
            ...(scenarios === undefined ? {} : { scenarios }),
            onProgress: (phase) => Watchdog.note(project, phase),
        }),
    );
    project.onTestsRerun(async () => {
        await served.rebuild();
    });

    // launch the headless Chromium every scenario of the run connects to
    const browser = await launchBrowser();
    started.defer(async () => browser.close());
    project.provide("host", {
        kind: "memory",
        endpoint: browser.wsEndpoint(),
        origin: served.origin,
    });

    // tell an open run where the scenarios and the static site answer, live across its reruns
    if (isEager) {
        const apps = served.apps().map((url) => `app: ${url}\n`);
        host.process.stderr.writeSync(
            `scenarios: ${served.previewUrl}?name=<scenario>\nsite: ${served.origin}/\n${apps.join("")}`,
        );
    }

    return async () => started.disposeAsync();
}
