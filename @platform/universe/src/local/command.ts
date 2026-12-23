import type { Environment, HostCapability } from "@destack/environment";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalUniverse, SUPERVISOR_PID_FILE } from "./local.ts";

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
        const local = await LocalUniverse.of(flags, environment);
        using listening = new DisposableStack();
        const served = local.serve(interruption(environment, listening), true, isRestored);
        while ((await served.next()).done !== true) {
            local.printReady();
        }
        local.scope.log.info("platform.universe.stopped");

        return;
    }

    // supervise a Bun worker process so `local publish` and `local restart` reload fresh engine code
    let isRestored = arguments_.includes("--restored");
    const flags = arguments_.filter((argument) => argument !== "--restored");
    const local = await LocalUniverse.of(flags, environment);
    const pidPath = join(local.directory, SUPERVISOR_PID_FILE);
    await environment.files.mkdir(local.directory, { recursive: true });
    await environment.files.writeTextFile(pidPath, `${String(environment.process.id)}\n`);
    using listening = new DisposableStack();
    const stopping = interruption(environment, listening);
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
    try {
        while (!stopping.aborted) {
            // spawn a fresh Bun child importing the latest workspace engine source
            await local.forgetFailure();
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
            const code = await child.exited;
            activeChild = undefined;

            // serve what was published last from here on, as `local publish` ships the checkout
            isRestored = true;

            // stay up after a failed worker until the next restart
            const resumed = AbortSignal.any([stopping, restarting.signal]);
            if (code !== 0 && !resumed.aborted) {
                const resuming = new Promise((resolve) => {
                    resumed.addEventListener("abort", resolve, { once: true });
                });
                await local.recordFailure(`its worker exited with code '${String(code)}'`);
                await resuming;
            }
        }
    } finally {
        await environment.files.remove(pidPath, { force: true });
    }
}

/** Restart a local universe on fresh code without publishing: `local restart [<flags>]`. */
export async function restartLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // signal a restart
    const local = await LocalUniverse.of(arguments_, environment);
    const signaledAt = environment.clock.now();
    await local.restart();

    // wait for a start after the signal
    await local.awaitStart((start) => start.startedAt > signaledAt);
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
    const { developDistribution } = await import("@platform/distribution");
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
    // ship the checkout's releases
    const local = await LocalUniverse.of(arguments_, environment);
    const isReleased = await local.publish("distribution");
    local.scope.log.info(isReleased ? "platform.release.published" : "platform.release.unchanged", {
        "platform.release.universe": local.deployment.name,
    });

    // wait for a start serving the new manifest
    const manifest = await local.manifest();
    await local.awaitStart((start) => start.manifest === manifest);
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
    const isRestored = await local.reset(isFresh);
    local.scope.log.info("platform.universe.reset", {
        "db.namespace": local.database,
        "file.path": local.directory,
    });

    // serve it, skipping redundant publishes when a matching snapshot was restored
    await universeLocal(environment, isRestored ? ["--restored", ...flags] : flags);
}
