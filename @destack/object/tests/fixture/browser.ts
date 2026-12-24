import { abortable, TaskGroup } from "@destack/environment";
import type { DatabaseConnection } from "@destack/db/database";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { broadcastChannel } from "@destack/db/channel";
import type { SimulatedBrowserEnvironment } from "@destack/environment/browser/simulation";
import type { Subject } from "@destack/sync";
import type { OtlpSend } from "@destack/telemetry/otlp";
import { type BrowserTabWorker } from "../../src/client/election.ts";
import { BrowserDevice } from "../../src/device/browser.ts";
import { type ObjectRemote } from "../../src/client/index.ts";
import { DeviceReplica } from "../../src/device/index.ts";
import type { ObjectType } from "../../src/object/object.ts";
import { spaceId } from "./device.ts";

/** Open a device's database in memory with a client's tables, standing in for its OPFS file. */
export async function deviceDatabase(
    objects: Readonly<Record<string, ObjectType>>,
    environment: SimulatedBrowserEnvironment,
): Promise<DatabaseConnection> {
    const memory = await WasmClient.memory(environment);

    return connectWasmSqlite(memory, DeviceReplica.tables(objects), { name: "notes", environment });
}

/** Serve a person's device to a browser's tabs over one database, as its worker does. */
export function deviceWorker(options: {
    readonly database: DatabaseConnection;
    readonly objects: Readonly<Record<string, ObjectType>>;
    readonly caller: Subject;
    readonly device: Subject;
    /** Reach the machine for a scope, every scope over one connection. */
    readonly remote: (scope: string) => ObjectRemote;
    readonly environment: SimulatedBrowserEnvironment;
    /** The device's own scope, the space by default. */
    readonly scope?: string;
    /** Send each stored telemetry export, taking it at once by default. */
    readonly deliver?: OtlpSend;
    /** Take each device the worker serves, such as to read its holds. */
    readonly served?: (device: BrowserDevice) => void;
}): BrowserTabWorker {
    return async () => {
        // migrate the database in the person's scope, as the page's worker does
        const { environment, remote, scope: own = spaceId } = options;
        await DeviceReplica.migrate(options.database, options.caller.id, options.objects);

        // serve the device on the tabs' channel, following each scope over one connection
        const device = await BrowserDevice.open({
            ...options,
            channel: broadcastChannel("destack:notes", environment),
            scope: own,
            remote: remote(own),
            publisher: remote,
            deliver: options.deliver ?? (async () => {}),
        });

        // run it until the leading tab stops it
        options.served?.(device);
        const tasks = new TaskGroup();
        tasks.run((signal) => device.run(signal));

        return async () => {
            await tasks.close();
            await device.close();
        };
    };
}

/** Hold some of a remote's calls until a promise settles, as a machine answering late. */
export function holdRemote(
    remote: ObjectRemote,
    until: Promise<void>,
    held: ReadonlySet<"stream" | "push">,
): ObjectRemote {
    return {
        connection: remote.connection,
        stream: async function* (subscription, signal) {
            // follow once released
            if (held.has("stream")) {
                await until;
            }
            yield* remote.stream(subscription, signal);
        },
        request: async (subscription) => {
            // follow more on an open stream once released
            if (held.has("stream")) {
                await until;
            }
            await remote.request(subscription);
        },
        push: async (home, push, signal) => {
            // push once released, unless its device stops first
            if (held.has("push")) {
                await (signal === undefined ? until : abortable(until, signal));
            }

            return remote.push(home, push, signal);
        },
        apply: (subscription, pages, signer) => remote.apply(subscription, pages, signer),
        call: (scope, call, signer) => remote.call(scope, call, signer),
        search: (request, signal) => remote.search(request, signal),
        broadcast: (scope, object, event, signer) => remote.broadcast(scope, object, event, signer),
        reconnect: () => remote.reconnect(),
        describe: (signal) => remote.describe(signal),
        caller: (scope, signal) => remote.caller(scope, signal),
        declarations: (build, kind, signal) => remote.declarations(build, kind, signal),
        types: (scope, request, signal) => remote.types(scope, request, signal),
    };
}
