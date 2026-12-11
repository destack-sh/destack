import { fileURLToPath } from "node:url";
import { Workspace, CompilerPool } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/package/toolchain";

/** The notebook package, whose closure the build tests compile on. */
const NOTEBOOK = fileURLToPath(new URL("../../tests/fixture/notebook/", import.meta.url));

/** Store the notebook package's dependency builds once per scenario run. */
export default async function setup(): Promise<void> {
    // store the dependencies of the notebook, whose engine packages the engine provides
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTEBOOK, compilers, { resolver });
    await (await workspace.package(workspace.directory, "development")).storeDependencies({});
}
