import type { DatabaseConnection } from "@destack/db/database";
import type { Channel } from "@destack/db";
import { abortable, TaskGroup, type Environment } from "@destack/environment";
import type { OtlpSend } from "@destack/telemetry/otlp";
import type {} from "@destack/environment/browser";
import type { Duration } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { Caller } from "@destack/access";
import { DeviceDescriptions } from "./description.ts";
import { DeviceReplica, type DeviceClient } from "./replica.ts";
import { DeviceElection } from "../client/election.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectChannelServer } from "../replica/server.ts";
import { TelemetryScope } from "@destack/telemetry";
import type { ObjectRemote } from "../replica/remote.ts";

export { ObjectChannelServer };

/** A person's objects of one app in one browser, serving the tabs of every scope. */
export class BrowserDevice<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> {
    /** The device's client of the person's scope, predicting and pushing the tabs' writes. */
    readonly client: DeviceClient<Objects>;
    /** The device's client of each other scope its tabs opened, by scope. */
    readonly #scopes: Map<string, Promise<DeviceClient<Objects>>>;
    /** Stop serving the tabs, once. */
    readonly #stop: () => Promise<void>;
    /** Send a stored telemetry export to the device's origin. */
    readonly #deliver: OtlpSend;
    /** Abort the device's running loops when it closes or its host signal aborts. */
    readonly #stopping: AbortController;
    /** The device's running push, follow and telemetry delivery loops, rejecting once they fail. */
    readonly #running: Promise<void>;
    /** The shared shutdown promise once the channel and clients begin closing. */
    #shutting: Promise<void> | undefined;

    /** Serve the clients of the tabs' scopes on a channel and start their sync loops. */
    private constructor(
        client: DeviceClient<Objects>,
        scopes: Map<string, Promise<DeviceClient<Objects>>>,
        stop: () => Promise<void>,
        deliver: OtlpSend,
    ) {
        // assign the clients, the channel's stop and the telemetry's delivery
        this.client = client;
        this.#scopes = scopes;
        let stopped: Promise<void> | undefined;
        this.#stop = () => (stopped ??= stop());
        this.#deliver = deliver;
        this.#stopping = new AbortController();
        this.#running = this.#run(this.#stopping.signal);
        this.#running.catch(() => undefined);
    }

    /** Open a person's objects over a database, and serve the tabs on a channel as that person. */
    static async open<const Objects extends Readonly<Record<string, ObjectType>>>(options: {
        /** The device's database of every scope its tabs open, an OPFS file in a browser. */
        readonly database: DatabaseConnection;
        /** The channel the person's tabs call the device on. */
        readonly channel: Channel<unknown>;
        /** The object types to replicate, by key. */
        readonly objects: Objects;
        /** Extra object types already known locally, avoiding remote type lookups. */
        readonly known?: readonly ObjectType[];
        /** The person's scope, whose own objects the device stores. */
        readonly scope: string;
        /** The person whose tabs share the device. */
        readonly caller: Subject;
        /** The browser's device storing device-scoped local objects, absent for a visitor. */
        readonly device?: Subject;
        /** The node the device follows and writes through: the machine serving its scope. */
        readonly remote: ObjectRemote;
        /** Open the node toward each followed scope's home, the remote by default. */
        readonly publisher?: (home: string) => ObjectRemote;
        /** The most replicated rows, absent to delete the rows of closed queries. */
        readonly storage?: { readonly rows: number };
        /** How long the device's log retains changes, a minute by default. */
        readonly log?: { readonly retention: Duration };
        /** Send a stored telemetry export to the device's origin. */
        readonly deliver: OtlpSend;
        /** The environment the device runs in, with the browser's locks. */
        readonly environment: Environment<"locks" | "storage"> & Environment;
    }): Promise<BrowserDevice<Objects>> {
        // open the person's client over the device's database
        const client = await DeviceReplica.open(options);

        // open another scope's client over the device's store once a tab asks for it
        const scopes = new Map<string, Promise<DeviceClient<Objects>>>();
        const scoped = (scope: string): Promise<DeviceClient<Objects>> => {
            // take the person's or an opened scope's client
            const known = scope === options.scope ? Promise.resolve(client) : scopes.get(scope);
            if (known !== undefined) {
                return known;
            }

            // open the scope's client once, keeping it for its later tabs and evicting on failure
            const opened = client.$at(scope).catch((error: unknown) => {
                if (scopes.get(scope) === opened) {
                    scopes.delete(scope);
                }
                throw error;
            });
            scopes.set(scope, opened);

            return opened;
        };

        // serve the tabs as the person, and cache store descriptions across tabs until reconnect
        const { remote } = options;
        const descriptions = new Map<string, ReturnType<ObjectRemote["describe"]>>();
        const describe: ObjectRemote["describe"] = (scope) => {
            // reuse an in-flight or resolved description, evicting on failure
            let pending = descriptions.get(scope);
            if (pending === undefined) {
                pending = remote.describe(scope).catch((error: unknown) => {
                    if (descriptions.get(scope) === pending) {
                        descriptions.delete(scope);
                    }
                    throw error;
                });
                descriptions.set(scope, pending);
            }

            return pending;
        };
        const described = new DeviceDescriptions(
            {
                connection: remote.connection,
                describe,
                types: (...read) => remote.types(...read),
            },
            options.caller,
            options.environment,
        );
        const server = new ObjectChannelServer(
            options.channel,
            {
                node: client,
                remote: {
                    ...client.$store.asRemote(Caller.of(options.caller)),
                    reconnect: () => {
                        descriptions.clear();

                        return remote.reconnect();
                    },
                    describe: (scope, signal) => described.describe(scope, signal),
                    declarations: (scope, build, kind, signal) =>
                        remote.declarations(scope, build, kind, signal),
                    types: (scope, request, signal) => described.types(scope, request, signal),
                },
                replicas: scoped,
                ended: DeviceElection.ended(options.environment),
            },
            options.environment,
        );

        return new BrowserDevice(client, scopes, () => server.close(), options.deliver);
    }

    /** Open the device a starting tab asks for, tell the tab it serves or why not, and run it. */
    static async start(
        scope: DeviceWorkerScope,
        open: (message: unknown) => Promise<BrowserDevice>,
        message: unknown,
    ): Promise<void> {
        // tell the tab why the device does not serve
        const opened = await open(message).then(
            (device) => ({ device }),
            (error: unknown) => ({ error }),
        );
        if ("error" in opened) {
            // log the failure with its stack
            globalThis.reportError(opened.error);
            scope.postMessage(BrowserDevice.failed(opened.error));

            return;
        }

        // close the device once the tab asks, its next message, then tell the tab
        const { device } = opened;
        const closing = Promise.withResolvers<void>();
        scope.addEventListener("message", () => closing.resolve(), { once: true });
        const closed = closing.promise.then(async () => {
            await device.close();
            scope.postMessage({ kind: "closed" });
        });

        // serve until the worker ends or the device fails, telling the tab why
        scope.postMessage({ kind: "serving" });
        await Promise.race([closed, device.run(new AbortController().signal)]).catch(
            (error: unknown) => scope.postMessage(BrowserDevice.failed(error)),
        );
    }

    /** Write why a starting tab's device fails. */
    static failed(error: unknown): {
        readonly kind: "failed";
        readonly message: string;
        readonly stack?: string;
    } {
        // send the stack to the tab
        return error instanceof Error && error.stack !== undefined
            ? { kind: "failed", message: `${error.name}: ${error.message}`, stack: error.stack }
            : { kind: "failed", message: String(error) };
    }

    /** Wait until the device stops running, aborting it when the signal aborts. */
    async run(signal: AbortSignal): Promise<void> {
        // link the caller's signal to the device's own stop controller
        const stop = () => this.#stopping.abort(signal.reason);
        // abort right away when the signal is already aborted
        if (signal.aborted) {
            stop();
        }
        // forward a later abort to the device
        else {
            signal.addEventListener("abort", stop, { once: true });
        }

        try {
            await this.#running;
        } finally {
            signal.removeEventListener("abort", stop);
        }
    }

    /** Push the tabs' writes, follow their queries and send the stored telemetry until aborted. */
    async #run(signal: AbortSignal): Promise<void> {
        // run the client, and deliver stored telemetry untraced once the client is ready
        const { telemetry } = this.client.$environment;
        const group = new TaskGroup(signal);

        // drop the tabs' open mutations as it stops, as the loops wait for their database
        signal.addEventListener("abort", () => void this.#stop().catch(globalThis.reportError), {
            once: true,
        });
        group.run(async (running) => await this.client.$run(running));
        group.run(async (running) => {
            // wait for initial access readiness so telemetry follows startup reads
            await abortable(this.client.$ready, running).catch(() => undefined);
            if (!running.aborted) {
                await telemetry.untraced(() => this.client.$deliver(this.#deliver, running));
            }
        });

        // capture an unexpected failure and close the channel so waiting tabs fail loudly
        await group.join().catch(async (error: unknown) => {
            if (error !== signal.reason) {
                TelemetryScope.of(import.meta.destack.package, telemetry).captureException(error, {
                    isEscaped: true,
                });
                await this.#shutdown();
                throw error;
            }
        });
    }

    /** Stop the sync loops, stop serving the tabs and close the clients. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#running.catch(() => undefined);
        await this.#shutdown();
    }

    /** Stop serving the tabs and close every scope client once. */
    #shutdown(): Promise<void> {
        // close the channel and clients once across normal close and failure shutdown
        this.#shutting ??= (async () => {
            await this.#stop();
            for (const opened of this.#scopes.values()) {
                await opened.then(
                    (scope) => scope.$close(),
                    () => undefined,
                );
            }
            await this.client.$close();
        })();

        return this.#shutting;
    }
}

/** The global scope of a device worker: the messages of the tab that started it. */
export interface DeviceWorkerScope {
    /** Listen to the starting tab's next message: asking for the device, then for its end. */
    readonly addEventListener: (
        type: "message",
        listener: (event: MessageEvent<unknown>) => void,
        options: { readonly once: true },
    ) => void;
    /** Tell the starting tab the device serves, why it cannot, or that it closed. */
    readonly postMessage: (message: unknown) => void;
}
