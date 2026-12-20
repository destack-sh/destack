import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import type { Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { broadcastChannel, connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { BrowserDevice, type DeviceWorkerScope } from "@destack/object/device/browser";
import { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import {
    ObjectDescription,
    type ObjectRemote,
    type ObjectType,
    ObjectTypePool,
} from "@destack/object";
import { OriginPath, type PackageVersion } from "@destack/package";
import { present, schema, Version } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { LineExporter } from "@destack/environment/line";
import { startWorkerTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { type CaptureScope, TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { DeviceRequest, DeviceRole } from "../browser/request.ts";
import { PageAuthorization } from "../browser/authorization.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** A command from a mounted app on the user's host channel to run its device in this worker. */
const HostCommand = schema.discriminatedUnion("kind", [
    schema.object({
        kind: schema.literal("host"),
        id: schema.string(),
        request: DeviceRequest,
        types: schema.array(ObjectTypeReference),
        descriptions: schema.array(ObjectDescription),
    }),
    schema.object({
        kind: schema.literal("stop"),
        name: schema.string(),
        id: schema.string(),
    }),
]);

/** Preload the worker's SQLite WebAssembly runtime before the first device message arrives. */
export function preloadDevice(environment: Environment): void {
    WasmClient.preload(environment);
}

/** Serve a package's device from its worker, over the person's database file. */
export function serveDevice(
    objects: readonly ObjectType[],
    scope: DeviceWorkerScope & CaptureScope,
    message: unknown,
    source: PackageVersion,
    loading: { readonly start: number; readonly end: number },
    environment: Environment & Environment<"broadcast" | BrowserCapability>,
): Promise<void> {
    // start loading SQLite WASM immediately while the worker shakes hands and starts telemetry
    WasmClient.preload(environment);

    return BrowserDevice.start(
        scope,
        async (started) => {
            // store the device's telemetry and uncaught failures in its database once open,
            //  delivered to the package's origin as the network allows
            const request = DeviceRequest.parse(started);
            const authorize = async (call: Request) =>
                PageAuthorization.authorize(call, request.session);
            const target = {
                endpoint: `${request.root}${OriginPath.telemetry}`,
                fetch: async (fetched: Request) =>
                    environment.network.fetch(await authorize(fetched)),
                environment,
            };
            const replica = Promise.withResolvers<DeviceReplica>();
            const exporter = new OtlpExporter(
                async (signal, body) => (await replica.promise).$export(signal, body),
                LineExporter.reportToConsole,
            );

            // print the device's records from its page's level
            const local = LineExporter.at(source.version, request.log);
            const telemetry = await startWorkerTelemetry(
                exporter.options(source, {
                    local,
                    meters: () => TelemetryMeterProvider.none(),
                }),
                environment,
                scope,
            );
            const build = Version.isRelease(source.version) ? request.build : null;
            const traced = { ...environment, telemetry, build };
            const instruments = TelemetryScope.of(import.meta.destack.package, telemetry);

            // record the worker loading its modules, timed before its telemetry started
            instruments.span.record(
                "destack.device.load",
                {},
                {
                    ...loading,
                    elapsed: loading.end - loading.start,
                },
            );

            // open the device in a span, each of its steps in its own
            const opening = instruments.span("destack.device.open", {}, async () => {
                // open the device's database file in the person's scope
                const { name } = request;
                const stored = DeviceRole.objects(objects, DeviceRole.played(request.device));
                const database = await instruments.span("destack.device.database", {}, async () =>
                    connectWasmSqlite(
                        await WasmClient.opfs(name, traced, `destack-${request.caller.id}`),
                        DeviceReplica.tables(stored),
                        {
                            name,
                            log: "session",
                            environment: traced,
                        },
                    ),
                );
                await DeviceReplica.migrate(database, request.caller.id, stored);

                // follow and write each scope over a connection at its own path
                const connection = ObjectConnection.at(request.root, request.caller.id, {
                    authorize,
                    environment: traced,
                });

                // serve the person's device in the person's scope, storing the telemetry in it
                const device = await instruments.span("destack.device.client", {}, () =>
                    BrowserDevice.open({
                        database,
                        channel: broadcastChannel(`destack:${name}`, traced),
                        objects: stored,
                        scope: request.caller.id,
                        caller: request.caller,
                        ...(request.device === undefined ? {} : { device: request.device }),
                        remote: connection,
                        publisher: (followed) => connection.home(followed),
                        deliver: (signal, body, abort) =>
                            OtlpExporter.post(target, signal, body, abort),
                        environment: traced,
                    }),
                );
                replica.resolve(device.client);

                // accept sibling trusted apps' devices hosted inside this running user worker
                const stopHosted = acceptHostedDevices(
                    request.caller.id,
                    objects,
                    traced,
                    instruments,
                );
                const close = device.close.bind(device);
                device.close = async () => {
                    await stopHosted();
                    await close();
                };

                return device;
            });

            // fail the stored telemetry's wait once the device cannot open
            opening.catch((error: unknown) => replica.reject(error));

            return await opening;
        },
        message,
    );
}

/** Factories for a hosted device's database and remote, defaulting to OPFS and HTTP. */
export interface HostedDeviceStores {
    /** Open the hosted installation's SQLite database and cleanup handle for its tables. */
    readonly database: (
        name: string,
        tables: readonly Table[],
    ) => Promise<{ readonly database: DatabaseConnection; readonly close: () => Promise<void> }>;
    /** Open the hosted installation's remote connection and cleanup handle. */
    readonly remote: (request: DeviceRequest) => {
        readonly remote: ObjectRemote;
        readonly publisher: (home: string) => ObjectRemote;
        readonly close: () => void;
    };
}

/** Listen on the user's host channel to run mounted sibling apps' devices inside this worker. */
export function acceptHostedDevices(
    userId: string,
    knownObjects: readonly ObjectType[],
    environment: Environment & Environment<"broadcast" | BrowserCapability>,
    instruments: TelemetryScope,
    stores?: HostedDeviceStores,
): () => Promise<void> {
    // open the user's host control channel and track hosted devices and in-flight stops by name
    const port = environment.broadcast.open(`destack:${userId}:host`);
    const hosted = new Map<
        string,
        { readonly id: string; readonly device: Promise<BrowserDevice> }
    >();
    const stopping = new Map<string, Promise<void>>();
    const stop = (name: string, entry: Promise<BrowserDevice>): void => {
        const closed = entry
            .then((device) => device.close())
            .catch(reportError)
            .finally(() => {
                if (stopping.get(name) === closed) {
                    stopping.delete(name);
                }
            });
        stopping.set(name, closed);
    };
    const subscription = port.on((message) => {
        // refuse a malformed host command to its sender, ignoring unrelated messages
        const parsed = HostCommand.safeParse(message);
        if (!parsed.success) {
            // answer a host command by its id
            const asked = schema
                .object({ kind: schema.literal("host"), id: schema.string() })
                .safeParse(message);
            if (asked.success) {
                port.send({
                    kind: "host-failed",
                    id: asked.data.id,
                    message: parsed.error.message,
                });
            }

            return;
        }
        const command = parsed.data;

        // host a child installation's device with its own OPFS database and grant session
        if (command.kind === "host") {
            const { id, request, types, descriptions } = command;
            const { name } = request;
            const current = hosted.get(name);
            let opening: Promise<BrowserDevice>;
            // wait for any prior stop of this installation to release its OPFS handles first
            if (current === undefined) {
                const prior = stopping.get(name);
                opening = (prior ?? Promise.resolve()).then(() =>
                    openHostedDevice(
                        request,
                        types,
                        descriptions,
                        knownObjects,
                        environment,
                        instruments,
                        stores,
                    ),
                );
            }
            // reuse the active hosted device when already opening or open
            else {
                opening = current.device;
            }
            hosted.set(name, { id, device: opening });
            opening.then(
                () => {
                    if (hosted.get(name)?.device === opening) {
                        port.send({ kind: "host-serving", id });
                    }
                },
                (error: unknown) => {
                    if (hosted.get(name)?.device === opening) {
                        hosted.delete(name);
                    }
                    port.send({
                        kind: "host-failed",
                        id,
                        message: error instanceof Error ? error.message : String(error),
                    });
                },
            );
        }
        // stop a hosted child device only when the stop matches the active host's id
        else {
            const existing = hosted.get(command.name);
            if (existing !== undefined && existing.id === command.id) {
                hosted.delete(command.name);
                stop(command.name, existing.device);
            }
        }
    });

    // announce readiness for any host command sent while the worker was booting
    port.send({ kind: "host-ready" });

    return async () => {
        // stop accepting commands and close every hosted child device
        subscription[Symbol.dispose]();
        port.close();
        const remaining = [...hosted.entries()];
        hosted.clear();
        for (const [name, entry] of remaining) {
            stop(name, entry.device);
        }
        await Promise.all(stopping.values());
    };
}

/** Open a hosted child installation's device inside this worker with its own DB and grant. */
async function openHostedDevice(
    request: DeviceRequest,
    types: readonly ObjectTypeReference[],
    descriptions: readonly ObjectDescription[],
    knownObjects: readonly ObjectType[],
    environment: Environment & Environment<"broadcast" | BrowserCapability>,
    instruments: TelemetryScope,
    stores?: HostedDeviceStores,
): Promise<BrowserDevice> {
    // reconstruct the child app's object types from the descriptions sent by the host page
    const pool = ObjectTypePool.of(knownObjects);
    pool.declare(descriptions.filter((each) => !pool.objects.has(ObjectDescription.key(each))));
    const objects = types.map((reference) => {
        const key = ObjectTypeReference.key(reference);

        return present(pool.objects.get(key), `hosted object type '${key}'`);
    });
    const stored = DeviceRole.objects(objects, DeviceRole.played(request.device));

    // open the child installation's database and migrate its tables
    const { name } = request;
    const authorize = async (call: Request) => PageAuthorization.authorize(call, request.session);
    const target = {
        endpoint: `${request.root}${OriginPath.telemetry}`,
        fetch: async (fetched: Request) => environment.network.fetch(await authorize(fetched)),
        environment,
    };
    const tables = DeviceReplica.tables(stored);
    const openedDatabase = await instruments.span("destack.device.database", {}, async () => {
        if (stores === undefined) {
            const client = await WasmClient.opfs(name, environment, `destack-${request.caller.id}`);
            const database = connectWasmSqlite(client, tables, {
                name,
                log: "session",
                environment,
            });

            return { database, close: () => client.close() };
        }

        return await stores.database(name, tables);
    });
    const { database } = openedDatabase;
    let closeRemote: (() => void) | undefined;
    try {
        await DeviceReplica.migrate(database, request.caller.id, stored);

        // serve the child installation's device on its own channel with its own grant session
        const opened =
            stores === undefined
                ? (() => {
                      const connection = ObjectConnection.at(request.root, request.caller.id, {
                          authorize,
                          environment,
                      });

                      return {
                          remote: connection,
                          publisher: (followed: string) => connection.home(followed),
                          close: () => connection.close("the hosted device closed"),
                      };
                  })()
                : stores.remote(request);
        closeRemote = opened.close;

        // open and start serving the hosted device, closing its connection and database on stop
        const device = await instruments.span("destack.device.client", {}, () =>
            BrowserDevice.open({
                database,
                channel: broadcastChannel(`destack:${name}`, environment),
                objects: stored,
                known: [...pool.objects.values()],
                scope: request.caller.id,
                caller: request.caller,
                ...(request.device === undefined ? {} : { device: request.device }),
                remote: opened.remote,
                publisher: opened.publisher,
                deliver: (signal, body, abort) => OtlpExporter.post(target, signal, body, abort),
                environment,
            }),
        );
        const close = device.close.bind(device);
        device.close = async () => {
            await close();
            opened.close();
            await openedDatabase.close();
        };

        return device;
    } catch (error) {
        closeRemote?.();
        await openedDatabase.close().catch(() => undefined);
        throw error;
    }
}
