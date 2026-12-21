import { basename, dirname, join } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { Release } from "@destack/update/release";
import { CHECKOUT } from "./checkout.ts";
import { buildExecutable, Platform } from "./index.ts";

/** Compile the local CLI executable for this host into the destination path atomically. */
export async function buildCliExecutable(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // resolve the destination path and host platform
    const [destination] = arguments_;
    if (destination === undefined) {
        throw new Error("destination executable path is required");
    }
    const { files, host } = environment;
    const platform = Platform.of(Release.target(host.os, host.architecture));
    const directory = dirname(destination);
    await files.mkdir(directory, { recursive: true });

    // compile into a temporary file, then atomically replace the destination
    const temporary = join(directory, `.${basename(destination)}.${environment.process.id}`);
    const maps = join(directory, "maps");
    await buildExecutable(
        {
            root: CHECKOUT,
            entrypoint: join(CHECKOUT, "@destack/cli/src/main.ts"),
            sharing: join(CHECKOUT, "@destack/build"),
            outfile: temporary,
            maps,
            target: platform.target,
            runtime: platform.runtime,
        },
        environment,
    );
    await files.rename(temporary, destination);
}
