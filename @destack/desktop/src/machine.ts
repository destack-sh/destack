import { BunEnvironment } from "@destack/environment/bun";
import { Computer, type CommandLineRunner } from "@destack/machine/computer";
import { DESKTOP_OBJECTS } from "./object/index.ts";

/** Serve the computer in the system's environment, with the desktop's local objects. */
export async function main(execute: CommandLineRunner): Promise<void> {
    await Computer.run({ localObjects: DESKTOP_OBJECTS, execute }, BunEnvironment.system);
}
