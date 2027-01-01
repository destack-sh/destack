import { BunEnvironment } from "@destack/environment/bun";
import {
    Computer,
    type ComputerOptions,
    type PackageConfigurator,
} from "@destack/machine/computer";
import { DevelopmentEndpoints } from "@destack/machine/development";
import { DESKTOP_OBJECTS } from "./server/objects.ts";

/** Serve the computer in the system's environment, with the desktop's local objects. */
export async function main(
    configure?: PackageConfigurator,
    command?: ComputerOptions["command"],
): Promise<void> {
    await Computer.run(
        {
            localObjects: DESKTOP_OBJECTS,
            development: (builds, compilers, environment) =>
                new DevelopmentEndpoints(builds, compilers, environment),
            ...(configure === undefined ? {} : { configure }),
            ...(command === undefined ? {} : { command }),
        },
        BunEnvironment.system,
    );
}
