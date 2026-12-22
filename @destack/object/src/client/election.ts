import { type JsonObject, schema } from "@destack/schema";
import { type Environment, waitAborted } from "@destack/environment";
import type {} from "@destack/environment/browser";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/index.ts";
import { ObjectChannel, type PartyEnd } from "../replica/channel.ts";

/** What the device worker tells the tab that started it: it serves, or it failed. */
const WorkerAnswer = schema.discriminatedUnion("kind", [
    schema.object({ kind: schema.literal("serving") }),
    schema.object({
        kind: schema.literal("failed"),
        message: schema.string(),
        stack: schema.string().exactOptional(),
    }),
]);

/** A page standing in its device's election: the build it runs, and when it started. */
const Candidate = schema.object({ build: schema.string(), start: schema.number() });

/** The browser effects a tab takes: the origin's locks, broadcast channels and storage. */
export type BrowserTabEnvironment = Environment<"locks" | "broadcast" | "storage">;

/** Start the device worker until a signal, telling of its failure, and return how to stop it. */
export type BrowserTabWorker = (
    fail: (error: unknown) => void,
    signal: AbortSignal,
) => Promise<() => Promise<void>>;

/** A page's election to lead its device, running its worker while the page leads. */
export class DeviceElection {
    /** Rejects once the worker fails, which fails the page's tabs. */
    readonly failed: Promise<never>;
    /** Aborts the election, stopping a started worker. */
    readonly #stopping: AbortController;
    /** Settles once the page no longer leads or waits to. */
    readonly #leading: Promise<void>;

    /** Stand with a stopping controller, the settled election and its failure. */
    private constructor(stopping: AbortController, leading: Promise<void>, failed: Promise<never>) {
        this.#stopping = stopping;
        this.#leading = leading;
        this.failed = failed;
    }

    /** Tell when a tab ends by its lock, which the browser releases then. */
    static ended({ locks }: Environment<"locks">): PartyEnd {
        return async (party, signal) => {
            await locks.request(ObjectChannel.lock(party), { signal }, async () => undefined);
        };
    }

    /** Stand to lead a device with a page's build, starting its worker once the page leads. */
    static start(
        name: string,
        build: string,
        worker: BrowserTabWorker,
        environment: Environment<"locks" | "broadcast">,
    ): DeviceElection {
        // stop the election once it closes or fails
        const stopping = new AbortController();
        const { signal } = stopping;
        const failed = Promise.withResolvers<never>();
        failed.promise.catch(() => undefined);

        // announce the page to the device's other pages
        const candidate = { build, start: environment.clock.now() };
        const port = environment.broadcast.open(`destack:${name}:election`);
        const subscription = port.on((message) => {
            // order the pages by start, then by build
            const other = Candidate.parse(message);
            const isLater =
                other.start > candidate.start ||
                (other.start === candidate.start && other.build > candidate.build);

            // yield to a later page of another build
            if (other.build !== candidate.build && isLater) {
                failed.reject(
                    ObjectError.of(
                        "BUILD_CONFLICT",
                        `cannot lead device '${name}': a later page runs build '${other.build}'`,
                    ),
                );
                stopping.abort();
            }
        });
        port.send(candidate);
        signal.addEventListener("abort", () => {
            subscription[Symbol.dispose]();
            port.close();
        });

        // lead while holding the device's lock, until the worker fails
        const lead = async () => {
            if (!signal.aborted) {
                const working = Promise.withResolvers<never>();
                working.promise.catch(() => undefined);
                const stop = await worker(working.reject, signal);
                try {
                    await Promise.race([waitAborted(signal), working.promise]);
                } finally {
                    await stop();
                }
            }
        };
        const leading = environment.locks
            .request(`destack:${name}:device`, { signal }, lead)
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    failed.reject(error);
                }
            });

        return new DeviceElection(stopping, leading, failed.promise);
    }

    /** Start a module's device worker at once, asking it for the device once the page can. */
    static worker(
        module: URL,
        name: string,
        request: Promise<JsonObject>,
        environment: Environment<"storage" | "workers">,
        takePreloaded?: () => ReturnType<Environment<"workers">["workers"]["start"]> | undefined,
    ): BrowserTabWorker {
        return async (fail, signal) => {
            // ask to persist the storage beside the start, as a browser may wait for the person's answer
            const instruments = TelemetryScope.of(
                import.meta.destack.package,
                environment.telemetry,
            );
            void environment.storage
                .persist()
                .catch((error: unknown) => globalThis.reportError(error));

            // adopt a pre-started worker when available, else start one loading its modules
            const worker =
                takePreloaded?.() ??
                environment.workers.start(
                    (Worker) => new Worker(module, { type: "module", name: `destack:${name}` }),
                );

            // follow the worker's answers from its start, telling of a failure at any time
            const serving = Promise.withResolvers<void>();
            serving.promise.catch(() => undefined);
            const refuse = (message: string, stack?: string) => {
                // keep the worker's failure and stack as the cause
                const cause = new Error(message);
                if (stack !== undefined) {
                    cause.stack = stack;
                }
                const error = ObjectError.of(
                    "DATABASE_UNAVAILABLE",
                    `database '${name}' is unavailable: its worker failed: ${message}`,
                    { cause },
                );
                serving.reject(error);
                fail(error);
            };
            worker.addEventListener("message", (event) => {
                const answer = WorkerAnswer.parse(event.data);
                if (answer.kind === "failed") {
                    refuse(answer.message, answer.stack);
                } else {
                    serving.resolve();
                }
            });
            worker.addEventListener("error", (event) => refuse(event.message));

            // stop waiting for it once the page leaves the election
            const leaving = waitAborted(signal).then(() => signal.throwIfAborted());
            leaving.catch(() => undefined);

            // ask for the device once the page knows its request, stopping the worker if it never does
            const asked = await instruments
                .span("destack.device.election.request", { "destack.device.name": name }, () =>
                    Promise.race([request, leaving.then(() => request)]),
                )
                .catch((error: unknown) => {
                    worker.terminate();
                    throw error;
                });
            worker.postMessage(asked);

            // wait until the worker serves the device, stopping one that fails
            await instruments
                .span("destack.device.election.serve", { "destack.device.name": name }, () =>
                    Promise.race([serving.promise, leaving]),
                )
                .catch((error: unknown) => {
                    worker.terminate();
                    throw error;
                });

            return async () => worker.terminate();
        };
    }

    /** Leave the election, stopping a started worker. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#leading;
    }
}
