import { CompilerPool } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/package/toolchain";
import { present } from "@destack/schema";
import { testHost } from "@destack/test/host";
import { ScenarioServer } from "../scenario/origin.ts";

/** Warm a package's scenario page and its dependencies in the shared build store. */
async function warm(): Promise<void> {
    // open the shared store and build the scenario page eagerly
    const host = testHost();
    const root = present(host.process.arguments[0], "the package directory to warm");
    await using opened = new AsyncDisposableStack();
    const store = opened.use(await testStore());
    const compilers = opened.use(await CompilerPool.open(store, async () => Toolchain.workspace()));
    await ScenarioServer.open(root, store, compilers, true, undefined, false, undefined, host);
}

await warm();
