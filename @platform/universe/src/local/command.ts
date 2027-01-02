import { type Environment, type HostCapability, waitAborted } from "@destack/environment";
import { fileURLToPath } from "node:url";
import { LocalUniverse } from "./local.ts";

/** The path to the universe package's CLI entrypoint, spawned by the local supervisor. */
const ENTRYPOINT = fileURLToPath(new URL("../main.ts", import.meta.url));

/** Serve a local universe until an interrupt: `local universe [<flags of LocalUniverse>]`. */
export async function universeLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // run directly as a supervised worker when --worker is passed
    if (arguments_.includes("--worker")) {
        const isRestored = arguments_.includes("--restored");
        const flags = arguments_.filter(
            (argument) => argument !== "--worker" && argument !== "--restored",
        );
        const local = LocalUniverse.of(flags, environment);
        using listening = new DisposableStack();
        const served = local.serve(interruption(environment, listening), isRestored);
        while ((await served.next()).done !== true) {
            local.printReady();
        }
        local.scope.log.info("platform.universe.stopped");

        return;
    }

    // supervise workers until an interrupt
    const flags = arguments_.filter((argument) => argument !== "--restored");
    await using _supervision = await LocalUniverse.of(flags, environment).supervise();
    using listening = new DisposableStack();
    await superviseLocal(environment, arguments_, interruption(environment, listening));
}

/** Run a universe's workers one after another until a signal, each on the checkout's code. */
async function superviseLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
    stopping: AbortSignal,
): Promise<void> {
    // restart the worker on a signal, and stop it with the supervisor
    let isRestored = arguments_.includes("--restored");
    const flags = arguments_.filter((argument) => argument !== "--restored");
    const local = LocalUniverse.of(flags, environment);
    using listening = new DisposableStack();
    let activeChild: ReturnType<typeof environment.process.spawn> | undefined;
    let restarting = new AbortController();
    listening.use(
        environment.process.on("SIGUSR1", () => {
            restarting.abort();
            activeChild?.kill("SIGTERM");
        }),
    );
    stopping.addEventListener("abort", () => {
        activeChild?.kill("SIGTERM");
    });

    // loop spawning fresh Bun workers until interrupted
    for (;;) {
        // remove the last start, then stop on an interrupt
        await local.clearStart();
        if (stopping.aborted) {
            return;
        }

        // build the release again after a restart, as new code reads the tables of its own release
        isRestored &&= !restarting.signal.aborted;

        // spawn a fresh Bun child importing the latest workspace engine source
        restarting = new AbortController();
        const workerFlags = isRestored ? ["--restored", ...flags] : flags;
        const child = environment.process.spawn(
            [
                environment.process.executable,
                ENTRYPOINT,
                "local",
                "universe",
                "--worker",
                ...workerFlags,
            ],
            { stdin: "inherit", stdout: "inherit", stderr: "inherit" },
        );
        activeChild = child;

        // wait until it serves, then until it exits
        const exiting = new AbortController();
        const isServed = await Promise.race([
            local.awaitStart(() => true, exiting.signal).then(() => true),
            child.exited.then(() => false),
        ]);
        const code = await child.exited;
        exiting.abort();
        activeChild = undefined;

        // serve the last publish from here on, unless the worker ended before it published
        isRestored ||= code === 0 || isServed;

        // restart a worker that had served
        const resumed = AbortSignal.any([stopping, restarting.signal]);
        const message = `its worker exited with code '${String(code)}'`;
        if (code !== 0 && !resumed.aborted && isServed) {
            local.print("failed", `${message}: starting it again`);
        }
        // stay up after another failed worker until the next restart
        else if (code !== 0 && !resumed.aborted) {
            await using _start = await local.recordStart({ message });
            local.print("failed", `${message}: fix it, then run 'local restart'`);
            await waitAborted(resumed);
        }
    }
}

/** Restart a local universe on the checkout's code and releases: `local restart [<flags>]`. */
export async function restartLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // signal a restart
    const local = LocalUniverse.of(arguments_, environment);
    const signaledAt = environment.clock.now();
    await local.restart();

    // wait for a start after the signal
    await local.requireStart((start) => start.startedAt > signaledAt);
}

/** Serve a local universe and run the desktop app on its device: `local desktop [<flags>]`. */
export async function desktopLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // supervise the universe, removing the start an earlier supervisor left
    const local = LocalUniverse.of(arguments_, environment);
    await using _supervision = await local.supervise();
    await local.clearStart();

    // supervise the universe until an interrupt, or until the desktop app exits
    using listening = new DisposableStack();
    const interrupted = interruption(environment, listening);
    const exited = new AbortController();
    const stopping = AbortSignal.any([interrupted, exited.signal]);
    const supervising = superviseLocal(environment, arguments_, stopping).finally(() =>
        exited.abort("universe stopped"),
    );

    // run the desktop app from the first start on, as the operator the setup signed in
    const desktop = async () => {
        await local.awaitStart(() => true, stopping);
        const { developDistribution } = await import("@platform/distribution");
        await developDistribution(environment, local.variables, stopping);
    };
    const running = desktop().finally(() => exited.abort("desktop exited"));

    // stop both in full, then answer a failure of either unless an interrupt ended them
    const ended = await Promise.allSettled([supervising, running]);
    const failure = ended.find((each) => each.status === "rejected");
    if (failure !== undefined && !interrupted.aborted) {
        throw failure.reason;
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
    // ship the checkout's releases
    const local = LocalUniverse.of(arguments_, environment);
    const isReleased = await local.ship();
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
    const local = LocalUniverse.of(flags, environment);
    const isRestored = await local.reset(isFresh);
    local.scope.log.info("platform.universe.reset", {
        "db.namespace": local.database,
        "file.path": local.directory,
    });

    // serve it, skipping redundant publishes when a matching snapshot was restored
    await universeLocal(environment, isRestored ? ["--restored", ...flags] : flags);
}
