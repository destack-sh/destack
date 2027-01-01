import { BunEnvironment } from "@destack/environment/bun";
import {
    Computer,
    type ComputerOptions,
    type PackageConfigurator,
} from "@destack/machine/computer";
import { ScenarioPool } from "@destack/machine/scenario/pool";
import { DESKTOP_OBJECTS } from "./server/objects.ts";

/** Serve the computer in the system's environment, with the desktop's local objects. */
export async function main(
    configure?: PackageConfigurator,
    command?: ComputerOptions["command"],
): Promise<void> {
    await Computer.run(
        {
            localObjects: DESKTOP_OBJECTS,
            scenarios: (...options) => new ScenarioPool(...options),
            ...(configure === undefined ? {} : { configure }),
            ...(command === undefined ? {} : { command }),
        },
        BunEnvironment.system,
    );
}
