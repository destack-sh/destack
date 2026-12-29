import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { broadcastChannel } from "@destack/db/channel";
import { BrowserDevice, type DeviceWorkerScope } from "@destack/object/device/browser";
import { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import type { ObjectType } from "@destack/object";
import { OriginPath, type PackageVersion } from "@destack/package";
import { present, Version } from "@destack/schema";
import { Subject } from "@destack/sync";
import { TokenCache } from "@destack/access/token";
import { TelemetryScope } from "@destack/telemetry";
import { LineExporter } from "@destack/environment/line";
import { startWorkerTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { type CaptureScope, TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { DeviceRequest, DeviceRole } from "../browser/request.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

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
                DeviceRequest.authorize(call, request.session);
            const target = {
                endpoint: `${request.root}${OriginPath.telemetry}`,
                fetch: async (fetched: Request) =>
                    environment.network.fetch(await authorize(fetched)),
                environment,
            };
            // send the records to the origin until the database opens, then store them in it
            let opened: DeviceReplica | undefined;
            const exporter = new OtlpExporter(
                async (signal, body, abort) =>
                    opened === undefined
                        ? OtlpExporter.post(target, signal, body, abort)
                        : opened.$export(signal, body),
                LineExporter.reportToConsole,
            );

            // open the OPFS database in parallel with worker telemetry startup
            const { name } = request;
            const stored = DeviceRole.objects(objects, DeviceRole.played(request.device));
            const openingClient = WasmClient.opfs(
                name,
                environment,
                `destack-${request.caller.id}`,
            );
            openingClient.catch(() => undefined);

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
                const database = await instruments.span("destack.device.database", {}, async () =>
                    connectWasmSqlite(await openingClient, DeviceReplica.tables(stored), {
                        name,
                        log: "session",
                        environment: traced,
                    }),
                );
                await DeviceReplica.migrate(database, request.caller.id, stored);

                // follow and write each scope over a connection at its own path
                const sessions = new TokenCache();
                const connection = ObjectConnection.at(request.root, request.caller.id, {
                    authorize,
                    signing: (signer) => {
                        const actor = present(signer.actors.at(-1), "the installation acting");

                        return async (call) => {
                            // reuse the installation's session until shortly before it ends
                            const session = await sessions.token(
                                Subject.key(actor),
                                environment.clock.now(),
                                () => DeviceRequest.exchange(request, actor.id, traced),
                            );

                            return DeviceRequest.authorize(call, session);
                        };
                    },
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
                            OtlpExporter.send(target, signal, body, abort),
                        environment: traced,
                    }),
                );
                opened = device.client;

                return device;
            });

            return await opening;
        },
        message,
    );
}
