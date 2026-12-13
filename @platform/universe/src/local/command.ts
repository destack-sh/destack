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

    // serve until the first interrupt or termination, printing how to open it each time it serves
    using listening = new DisposableStack();
    const served = local.serve(interruption(environment, listening));
    while ((await served.next()).done !== true) {
        local.printReady();
    }
    local.scope.log.info("platform.universe.stopped");
}

/** Serve a local universe and run the desktop app on its device: `local desktop [<flags>]`. */
export async function desktopLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // serve until the first interrupt or termination, or until the desktop app exits
    const local = await LocalUniverse.of(arguments_, environment);
    using listening = new DisposableStack();
    const exited = new AbortController();
    const served = local.serve(
        AbortSignal.any([interruption(environment, listening), exited.signal]),
    );

    // run the desktop app once every machine first serves, as the operator the setup signed in
    if ((await served.next()).done === true) {
        return;
    }
    const desktop = developDistribution(environment, local.variables).finally(() =>
        exited.abort("desktop exited"),
    );

    // stop the universe in full before answering the desktop app's failure
    const [ran] = await Promise.allSettled([desktop, Array.fromAsync(served)]);
    local.scope.log.info("platform.universe.stopped");
    if (ran.status === "rejected") {
        throw ran.reason;
    }
}

/** Abort at the first interrupt or termination, releasing the handlers so a second exits. */
function interruption(
    environment: Environment<"process">,
    listening: DisposableStack,
): AbortSignal {
    // abort with the signal's name and release the handlers so a second signal terminates
    const stopping = new AbortController();
    const handlers = listening.use(new DisposableStack());
    for (const name of ["SIGINT", "SIGTERM"] as const) {
        handlers.use(
            environment.process.on(name, () => {
                handlers.dispose();
                stopping.abort(name);
            }),
        );
    }

    return stopping.signal;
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

/** Drop a local universe's state, then serve it: `local reset [--fresh] [<flags>]`. */
export async function resetLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // drop the universe's state, bypassing the seeded snapshot when --fresh is passed
    const isFresh = arguments_.includes("--fresh");
    const flags = arguments_.filter((argument) => argument !== "--fresh");
    const local = await LocalUniverse.of(flags, environment);
    await local.reset(isFresh);
    local.scope.log.info("platform.universe.reset", {
        "db.namespace": local.database,
        "file.path": local.directory,
    });

    // serve it, which sets the fresh universe up
    await universeLocal(environment, flags);
}
