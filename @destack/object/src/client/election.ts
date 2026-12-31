import { type JsonObject, schema, Version } from "@destack/schema";
import { ENGINE } from "@destack/db";
import {
    type Environment,
    type PreloadedWorker,
    waitAborted,
    type WorkerFailure,
} from "@destack/environment";
import type {} from "@destack/environment/browser";
import { broadcastChannel } from "@destack/db/channel";
import { TelemetryScope } from "@destack/telemetry";
import { ObjectError } from "../error/index.ts";
import { ObjectChannel } from "../replica/channel.ts";

/** The wait for a worker's answer, which leaves a train of thought whole (Nielsen, 1993). */
const ANSWER_MILLISECONDS = 1000;

/** The wait for a worker to close, which keeps a person's attention (Nielsen, 1993). */
const CLOSE_MILLISECONDS = 10_000;

/** What the device worker tells the tab that started it: it serves, it closed, or it failed. */
const WorkerAnswer = schema.discriminatedUnion("kind", [
    schema.object({ kind: schema.literal("serving") }),
    schema.object({ kind: schema.literal("closed") }),
    schema.object({
        kind: schema.literal("failed"),
        message: schema.string(),
        stack: schema.string().exactOptional(),
    }),
]);

/** The fields of a candidate. */
const candidateSchema = schema.object({
    /** The version of the page's engine. */
    engine: Version,
    /** The build the page runs. */
    build: schema.string(),
    /** When the page started. */
    start: schema.number(),
});

/** A page standing in its device's election: the engine and build it runs, and its start. */
const Candidate = Object.assign(candidateSchema, {
    /** Report whether a page leads before another: by engine, then by start, then by build. */
    isLater(one: Candidate, other: Candidate): boolean {
        // order them by engine, else by start, else by build
        const engine = Version.compare(one.engine, other.engine);
        const order = engine === 0 ? one.start - other.start : engine;

        return order === 0 ? one.build > other.build : order > 0;
    },
});

/** A page standing in its device's election. */
type Candidate = schema.Infer<typeof candidateSchema>;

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
    static ended({
        locks,
    }: Environment<"locks">): (party: string, signal: AbortSignal) => Promise<void> {
        return async (party, signal) => {
            await locks.request(ObjectChannel.lock(party), { signal }, async () => undefined);
        };
    }

    /** Stand to lead a device with a page's build, starting its worker once the page leads. */
    static start(
        name: string,
        build: string,
        worker: BrowserTabWorker,
        environment: Environment<"locks" | "broadcast" | "display">,
    ): DeviceElection {
        // stop the election once it closes or fails
        const stopping = new AbortController();
        const { signal } = stopping;
        const failed = Promise.withResolvers<never>();
        failed.promise.catch(() => undefined);

        // announce the page to pages before Candidate.engine
        const start = environment.clock.now();
        const earlier = environment.broadcast.open(`destack:${name}:election`);
        earlier.send({ build, start });
        earlier.close();

        // announce the page to the device's other pages
        const candidate: Candidate = { engine: ENGINE, build, start };
        const port = environment.broadcast.open(`destack:${name}:candidate`);
        const subscription = port.on((message) => {
            // share the device with a page of the same build
            const other = Candidate.parse(message);
            if (other.build === candidate.build) {
                return;
            }

            // yield to a later page
            if (Candidate.isLater(other, candidate)) {
                failed.reject(
                    ObjectError.of(
                        "BUILD_CONFLICT",
                        `cannot lead device '${name}': a later page runs build '${other.build}'`,
                    ),
                );
                stopping.abort();
            }
            // answer an earlier one, which yields then
            else {
                port.send(candidate);
            }
        });
        port.send(candidate);
        signal.addEventListener("abort", () => {
            subscription[Symbol.dispose]();
            port.close();
        });

        // stand until the page leaves, again each time it gives the device to a visible page
        const { locks } = environment;
        const lead = () => DeviceElection.#lead(name, worker, environment, signal);
        const stand = async () => {
            while (!signal.aborted) {
                await locks.request(`destack:${name}:device`, { signal }, lead);
            }
        };
        const showing = new AbortController();
        const leading = stand()
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    failed.reject(error);
                }
            })
            .finally(() => showing.abort());

        // tell the other pages while the page is visible
        const shown = AbortSignal.any([signal, showing.signal]);
        DeviceElection.#show(name, environment, shown).catch((error: unknown) => {
            if (!shown.aborted) {
                failed.reject(error);
            }
        });

        return new DeviceElection(stopping, leading, failed.promise);
    }

    /** Run the device's worker until the page leaves or, hidden, gives it to a visible page. */
    static async #lead(
        name: string,
        worker: BrowserTabWorker,
        environment: Environment<"locks" | "broadcast" | "display">,
        signal: AbortSignal,
    ): Promise<void> {
        // give the device to a visible page while hidden, which stands behind this one
        const { display, locks } = environment;
        const isHidden = () => display.visibility() === "hidden";
        const isOtherShown = async () =>
            await locks.request(
                `destack:${name}:visible`,
                { ifAvailable: true },
                async (lock) => lock === null,
            );
        if (signal.aborted || (isHidden() && (await isOtherShown()))) {
            return;
        }

        // step down once a visible page asks while this one is hidden
        const stepping = new AbortController();
        const port = environment.broadcast.open(`destack:${name}:handover`);
        const asked = port.on(() => {
            if (isHidden()) {
                stepping.abort();
            }
        });

        // run the worker until then, or until it fails
        const leaving = AbortSignal.any([signal, stepping.signal]);
        const working = Promise.withResolvers<never>();
        working.promise.catch(() => undefined);
        try {
            const stop = await worker(working.reject, leaving);
            try {
                await Promise.race([waitAborted(leaving), working.promise]);
            } finally {
                await stop();
            }
        } catch (error) {
            // stand again after a worker that stepped down while it started
            if (!stepping.signal.aborted) {
                throw error;
            }
        } finally {
            asked[Symbol.dispose]();
            port.close();
        }
    }

    /** Tell the pages while this one is visible, asking a slow hidden leader to step down. */
    static async #show(
        name: string,
        environment: Environment<"locks" | "broadcast" | "display">,
        signal: AbortSignal,
    ): Promise<void> {
        const { display, locks } = environment;
        while (!signal.aborted) {
            // share the lock until the page is hidden
            await display.until("visible", signal);
            const hiding = new AbortController();
            const shown = AbortSignal.any([signal, hiding.signal]);
            const showing = locks.request(
                `destack:${name}:visible`,
                { mode: "shared", signal },
                async () => await display.until("hidden", signal).finally(() => hiding.abort()),
            );
            showing.catch(() => undefined);

            // ask once where no worker answers in time
            const isAnswered = await DeviceElection.#isAnswered(name, environment, shown);
            if (!isAnswered && !shown.aborted) {
                const port = environment.broadcast.open(`destack:${name}:handover`);
                port.send(null);
                port.close();
            }
            await showing;
        }
    }

    /** Report whether the device's worker answers in time, unless the signal aborts first. */
    static async #isAnswered(
        name: string,
        environment: Environment<"broadcast">,
        signal: AbortSignal,
    ): Promise<boolean> {
        // ask the channel's node until it answers or the time is up
        const answered = new AbortController();
        const waiting = AbortSignal.any([signal, answered.signal]);
        try {
            return await Promise.race([
                ObjectChannel.probe(
                    broadcastChannel(`destack:${name}`, environment),
                    environment,
                    waiting,
                ).then(() => true),
                environment.clock.sleep(ANSWER_MILLISECONDS, waiting).then(() => false),
            ]);
        } catch (error) {
            // rethrow any failure but the signal's
            if (!signal.aborted) {
                throw error;
            }

            return false;
        } finally {
            answered.abort();
        }
    }

    /** Start a module's device worker at once, asking it for the device once the page can. */
    static worker(
        module: URL,
        name: string,
        request: Promise<JsonObject>,
        environment: Environment<"storage" | "workers" | "display">,
        takePreloaded?: () => PreloadedWorker | undefined,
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
            const preloaded = takePreloaded?.();
            const worker =
                preloaded?.thread ??
                environment.workers.start(
                    (Worker) => new Worker(module, { type: "module", name: `destack:${name}` }),
                );

            // end it as the page leaves, which frees its locks
            const closed = Promise.withResolvers<void>();
            const leave = environment.display.onLeave(() => end());
            const end = () => {
                leave[Symbol.dispose]();
                worker.terminate();
                closed.resolve();
            };

            // follow the worker's answers from its start, telling of a failure at any time
            let isServing = false;
            const serving = Promise.withResolvers<void>();
            serving.promise.catch(() => undefined);
            const refuse = (message = "its module did not load", stack?: string) => {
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
                closed.resolve();
                fail(error);
            };
            worker.addEventListener("message", (event) => {
                const answer = WorkerAnswer.parse(event.data);
                if (answer.kind === "failed") {
                    refuse(answer.message, answer.stack);
                } else if (answer.kind === "closed") {
                    closed.resolve();
                } else {
                    isServing = true;
                    serving.resolve();
                }
            });

            // take an uncaught error as its failure until it serves, which then tells of its own
            const onFailure = ({ message }: WorkerFailure) => {
                if (!isServing) {
                    refuse(message);
                }
            };
            if (preloaded?.failure === undefined) {
                worker.addEventListener("error", onFailure);
            }
            // read the failure of an adopted one, which may be over
            else {
                preloaded.failure
                    .then(onFailure)
                    .catch((error: unknown) => globalThis.reportError(error));
            }

            // stop waiting for it once the page leaves the election
            const leaving = waitAborted(signal).then(() => signal.throwIfAborted());
            leaving.catch(() => undefined);

            // ask for the device once the page knows its request, stopping the worker if it never does
            const asked = await instruments
                .span("destack.device.election.request", { "destack.device.name": name }, () =>
                    Promise.race([request, leaving.then(() => request)]),
                )
                .catch((error: unknown) => {
                    end();
                    throw error;
                });
            worker.postMessage(asked);

            // wait until the worker serves the device, stopping one that fails
            await instruments
                .span("destack.device.election.serve", { "destack.device.name": name }, () =>
                    Promise.race([serving.promise, leaving]),
                )
                .catch((error: unknown) => {
                    end();
                    throw error;
                });

            return async () => {
                // let it tell its changes and close, ending one that does not answer in time
                const waiting = new AbortController();
                const late = environment.clock.sleep(CLOSE_MILLISECONDS, waiting.signal);
                worker.postMessage({ kind: "close" });
                await Promise.race([closed.promise, late]);
                waiting.abort();
                end();
            };
        };
    }

    /** Leave the election, stopping a started worker. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#leading;
    }
}
