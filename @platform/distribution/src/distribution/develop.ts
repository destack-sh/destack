import { Profile } from "@destack/update/release";
import { join } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { configureApplication } from "./application.ts";
import { CHECKOUT } from "./checkout.ts";
import { releaseVersion } from "./distribution.ts";

/** Run the native shell with the local profile and its icons, on a device's variables. */
export async function developDistribution(
    environment: Environment<HostCapability>,
    device: Readonly<Record<string, string>> = {},
): Promise<void> {
    // isolate generated native configuration
    const { files, process } = environment;
    const staging = join(CHECKOUT, "dist/.build");
    await files.mkdir(staging, { recursive: true });
    const directory = await files.makeTemporaryDirectory("desktop-dev-", { directory: staging });
    const profile = new Profile("local");
    const version = releaseVersion(environment);

    // retain generated icons for Cargo's build and the complete interactive lifetime
    try {
        const configuration = await configureApplication(
            CHECKOUT,
            directory,
            profile,
            version,
            environment,
        );
        const child = process.spawn(["cargo", "run", "--manifest-path", "native/Cargo.toml"], {
            workingDirectory: join(CHECKOUT, "@destack/desktop"),
            variables: {
                ...process.variables,
                ...device,
                TAURI_CONFIG: configuration,
                DESTACK_PROFILE: profile.name,
                DESTACK_UNIVERSE_ORIGIN:
                    process.variables["DESTACK_UNIVERSE_ORIGIN"] ?? profile.universe,
                CARGO_TARGET_DIR: join(CHECKOUT, "dist/.native"),
            },
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
        });
        const code = await child.exited;
        if (code !== 0) {
            throw new Error(`desktop exited with status '${code}'`);
        }
    } finally {
        await files.remove(directory, { recursive: true, force: true });
    }
}
