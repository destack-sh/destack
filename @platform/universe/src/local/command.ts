import type { Environment, HostCapability } from "@destack/environment";
import { developDistribution } from "@platform/distribution";
import { LocalUniverse } from "./local.ts";

/** Serve a local universe until an interrupt: `local universe [<flags of LocalUniverse>]`. */
export async function universeLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // read the local universe, recording through the host's telemetry
    const local = await LocalUniverse.of(arguments_, environment);

    // serve until the first interrupt or termination, also while it starts
    using listening = new DisposableStack();
    await local.serve(interruption(environment, listening));
    local.scope.log.info("platform.universe.stopped");
}

/** Abort at the first interrupt or termination, listening until the stack is disposed. */
function interruption(
    environment: Environment<"process">,
    listening: DisposableStack,
): AbortSignal {
    // abort with the signal's name as the reason
    const stopping = new AbortController();
    for (const name of ["SIGINT", "SIGTERM"] as const) {
        listening.use(environment.process.on(name, () => stopping.abort(name)));
    }

    return stopping.signal;
}

/** Run the desktop app on a local universe's device: `local desktop [<flags of LocalUniverse>]`. */
export async function desktopLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    const local = await LocalUniverse.of(arguments_, environment);
    await developDistribution(environment, local.variables);
}

/** Publish the checkout's releases locally: `local publish [<flags of LocalUniverse>]`. */
export async function publishLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    const local = await LocalUniverse.of(arguments_, environment);
    const isReleased = await local.publish("distribution");
    local.scope.log.info(isReleased ? "platform.release.published" : "platform.release.unchanged", {
        "platform.release.universe": local.deployment.name,
    });
}

/** Drop a local universe's state, then serve it fresh: `local reset [<flags of LocalUniverse>]`. */
export async function resetLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // drop the universe's state
    const local = await LocalUniverse.of(arguments_, environment);
    await local.reset();
    local.scope.log.info("platform.universe.reset", {
        "db.namespace": local.database,
        "file.path": local.directory,
    });

    // serve it, which sets the fresh universe up
    await universeLocal(environment, arguments_);
}
