import { type JsonObject, schema } from "@destack/schema";
import { type Environment, waitAborted } from "@destack/environment";
import type {} from "@destack/environment/browser";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/index.ts";

/** What the device worker tells the tab that started it: it serves, or it failed to open. */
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

/** Start the device worker, returning how to stop it. */
export type BrowserTabWorker = () => Promise<() => Promise<void>>;

/** A page's election to lead its device, running its worker while the page leads. */
export class DeviceElection {
    /** Rejects once the worker fails to start, which fails the page's tabs. */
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

        // lead while holding the device's lock
        const lead = async () => {
            if (!signal.aborted) {
                const stop = await worker();
                try {
                    await waitAborted(signal);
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
        return async () => {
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

            // ask for the device once the page knows its request, stopping the worker if it never does
            const asked = await instruments
                .span(
                    "destack.device.election.request",
                    { "destack.device.name": name },
                    () => request,
                )
                .catch((error: unknown) => {
                    worker.terminate();
                    throw error;
                });
            worker.postMessage(asked);

            // wait until the worker serves the device, refusing one that cannot open its database or fails to load
            const message = await instruments.span(
                "destack.device.election.serve",
                { "destack.device.name": name },
                () =>
                    new Promise<unknown>((resolve, reject) => {
                        worker.addEventListener("message", (event) => resolve(event.data));
                        worker.addEventListener("error", (event) =>
                            reject(new Error(`the device worker failed: ${event.message}`)),
                        );
                    }),
            );
            const answer = WorkerAnswer.parse(message);
            if (answer.kind === "failed") {
                worker.terminate();
                // keep the worker's failure and stack as the cause
                const cause = new Error(answer.message);
                if (answer.stack !== undefined) {
                    cause.stack = answer.stack;
                }
                throw ObjectError.of(
                    "DATABASE_UNAVAILABLE",
                    `database '${name}' is unavailable: this browser cannot open it: ${answer.message}`,
                    { cause },
                );
            }

            return async () => worker.terminate();
        };
    }

    /** Leave the election, stopping a started worker. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#leading;
    }
}
