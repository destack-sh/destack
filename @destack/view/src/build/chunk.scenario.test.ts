import { expect, test } from "@destack/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BuildEngine, Workspace, CompilerPool } from "@destack/build";
import { testStore, testSimulation } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";

// @vitest-environment node

/** The notebook package, which declares a notebooks view. */
const NOTEBOOK = fileURLToPath(new URL("../../tests/fixture/notebook/", import.meta.url));

test("split views into chunks", async () => {
    // build the notebook package's browser output in development, at the source version
    await using _simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspacePackage = await (
        await Workspace.open(NOTEBOOK, compilers, { resolver })
    ).package(NOTEBOOK, "development");
    const dependencies = await workspacePackage.storeDependencies({});
    const { build } = await compilers.use(NOTEBOOK, (compiler) =>
        compiler.build({
            directory: NOTEBOOK,
            dependencies,
            links: {},
            engine: BuildEngine.of(resolver),
            outputs: { browser: { kind: "module", runtime: "browser" } },
            mode: "development",
            versions: { "@example/notebook": import.meta.destack.package.version },
        }),
    );

    // describe the view's chunk, its export and the scenario page
    const output = await build.output("browser");
    const entrypoint = output.views["notebooks"]?.entrypoint ?? "";

    // confirm the device module is exported directly without a separate worker stub asset
    const workers = (await build.files())
        .map((file) => file.path)
        .filter((path) => path.startsWith("output/browser/asset/") && path.endsWith(".js"));
    expect([
        Object.keys(output.views),
        output.scenario !== undefined,
        output.exports["./view/notebooks"]?.path === entrypoint,
        entrypoint === "output/browser/view-notebooks.js",
        output.exports["./device"]?.path === "output/browser/device.js",
        workers,
    ]).toEqual([["notebooks"], true, true, true, true, []]);

    // expect the notebook's handler in the device module alone, never in the view's
    const modules = new Map<string, string>();
    for (const file of await build.files()) {
        if (file.path.endsWith(".js")) {
            modules.set(file.path, new TextDecoder().decode(await build.load(file.path)));
        }
    }
    const hasHandler = (entry: string): boolean => {
        // follow every import from the entry, leaving out the worker's address
        const reached = new Set([entry]);
        for (const path of reached) {
            const code = modules.get(path) ?? "";
            for (const [, imported = ""] of code.matchAll(/(?:from|import)\s*\(?"(\.[^"]+)"/gu)) {
                reached.add(join(dirname(path), imported));
            }
        }

        return [...reached].some(
            (path) => modules.get(path)?.includes("Untitled notebook") === true,
        );
    };
    expect({
        view: hasHandler(entrypoint),
        device: hasHandler("output/browser/device.js"),
    }).toEqual({ view: false, device: true });
});
