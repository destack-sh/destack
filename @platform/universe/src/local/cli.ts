import { join } from "node:path";
import type { Environment, HostCapability } from "@destack/environment";
import { CHECKOUT } from "@platform/distribution/checkout";
import { LocalStage } from "./stage.ts";

/** Run the cli on a local universe's device: `local cli [<flags of LocalStage>] <command>`. */
export async function cliLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // split the stage's flags from the cli's own command
    const { stage, rest: command } = await LocalStage.read(arguments_, environment);

    // run the cli from its sources with the terminal attached, and exit with its status
    const { process } = environment;
    const child = process.spawn([process.executable, "run", "src/main.ts", ...command], {
        workingDirectory: join(CHECKOUT, "@destack/cli"),
        variables: { ...process.variables, ...stage.variables },
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
    });

    // pass an interrupt, a termination or a hangup to the cli while it runs, so it never outlives this process
    using forwarded = new DisposableStack();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        forwarded.use(process.on(signal, () => child.kill(signal)));
    }
    process.exitCode = await child.exited;
}
