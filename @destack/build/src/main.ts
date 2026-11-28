#!/usr/bin/env bun

import { fileURLToPath } from "node:url";

/** Run the compiler, answering the host's requests on this machine. */
export async function main(): Promise<void> {
    // load package sources with their module metadata, which loads rolldown's native binding
    await import("@destack/package/bun/preload");

    // remove the binding's path, which every other native binding would load as its own
    delete process.env["NAPI_RS_NATIVE_LIBRARY_PATH"];

    // load the environments of the machine Bun runs on
    const { BunEnvironment } = await import("@destack/environment/bun");

    // load the compiler's own program, package locator, definition and source version
    const [
        { Program, SourceVersion },
        { PackageLocator },
        { DependencyName, PackageDefinition },
        own,
    ] = await Promise.all([
        import("@destack/package/bun"),
        import("@destack/package/locator"),
        import("@destack/package"),
        import("../destack.json", { with: { type: "json" } }),
    ]);

    // read the modules the compiler shares with the code it loads, at the source version its host gives
    const { files, process: host } = BunEnvironment.system;
    const source = await SourceVersion.of(
        host.variables["DESTACK_VERSION"],
        fileURLToPath(new URL("..", import.meta.url)),
        BunEnvironment.system,
    );
    const program = await Program.current(
        async () => new PackageLocator(files, source).shared(import.meta.dirname),
        host.loader,
    );

    // read the packages the compiler's definition shares, its toolchain, apart from the builtins
    const { shares = [] } = PackageDefinition.parse(own.default);

    // link their modules known before loading, so the extensions the compiler imports share them
    await program.link(
        program.specifiers.filter((each) => shares.includes(DependencyName.of(each))),
    );

    // read the toolchain directory the compiler's starter names, required in a release
    const directory = BunEnvironment.system.process.variables["DESTACK_TOOLCHAIN"];

    // refuse a release started without its toolchain
    if (BunEnvironment.system.process.runtime.isStandalone && directory === undefined) {
        throw new Error("DESTACK_TOOLCHAIN is not set");
    }

    // load the tools on disk: a checked-out toolchain, or a workspace's packages
    const { Toolchain } = await import("@destack/check/toolchain");

    // select the named toolchain, else the workspace's
    const toolchain = directory === undefined ? Toolchain.workspace() : Toolchain.at(directory);

    // answer the host's requests on this machine
    await (
        await import("./build/worker.ts")
    ).CompilerWorker.run(program, toolchain, BunEnvironment.system);
}

// run the compiler as a program
if (import.meta.main) {
    await main();
}
