import { WORKERD_COMPATIBILITY_DATE, WORKERD_COMPATIBILITY_FLAGS } from "@destack/package/runtime";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { modulePlugin } from "@destack/package/vite";
import { testHost } from "@destack/test/host";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { expect, onTestFinished, test } from "@destack/test";

/** Run a scenario's front Worker and objects in the Workers runtime until the test ends. */
async function start(
    scenario: string,
    durableObjects: Record<string, string | { className: string; useSQLite: boolean }>,
): Promise<Miniflare> {
    // bundle the scenario with its declarations' module metadata
    const bundle = await rolldown({
        input: fileURLToPath(new URL(`./test/${scenario}.ts`, import.meta.url)),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        external: [/^node:/u, /^cloudflare:/u, "async_hooks", "events"],
        plugins: [
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });

    // run it with its objects
    const worker = new Miniflare({
        modules: true,
        script: output[0].code,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
        compatibilityFlags: WORKERD_COMPATIBILITY_FLAGS,
        durableObjects,
    });
    onTestFinished(() => worker.dispose());

    return worker;
}

test("answer a broken start in workerd with the caller's trace", async () => {
    // run a front Worker and an object whose start is broken in the Workers runtime
    const worker = await start("trace", { OBJECT: "BrokenObject" });

    // call it within a known trace
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const response = await worker.dispatchFetch("https://front.test/", {
        headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
    });

    // refuse it as internal, under the caller's trace through the front and the object
    expect([response.status, await response.json()]).toEqual([
        500,
        {
            defined: false,
            code: "INTERNAL_SERVER_ERROR",
            status: 500,
            reason: "INTERNAL_SERVER_ERROR",
            domain: "http",
            message: "internal server error",
            data: { traceId },
        },
    ]);
});

test("write presence over one connection", async () => {
    // be present on a board whose access is in the same object's durable database
    const worker = await start("presence", {
        STORE: { className: "PresenceStore", useSQLite: true },
    });
    const response = await worker.dispatchFetch("https://presence.test/");
    expect([response.status, await response.json()]).toEqual([
        200,
        {
            created: [{ activity: "viewing" }],
            updated: [{ activity: "editing" }],
            deleted: [],
        },
    ]);
});
