import { type Environment, Level, REQUEST_TIMEOUT_MILLISECONDS } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { broadcastChannel } from "@destack/db/channel";
import { BrowserDevice, type DeviceWorkerScope } from "@destack/object/device/browser";
import { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import type { ObjectType } from "@destack/object";
import { OriginPath, type PackageVersion } from "@destack/package";
import { Version } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { LineExporter } from "@destack/environment/line";
import { startWorkerTelemetry } from "@destack/telemetry/browser";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { type CaptureScope, TelemetryMeterProvider } from "@destack/telemetry/sdk";
import { DeviceRequest, DeviceRole } from "../browser/request.ts";
import { PageCache } from "./page.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** The most rows a person's device stores: 50,000 at about 3.4 KB each are 170 MB. */
const STORED_ROWS = 50_000;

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
                environment.clock,
            );

            // print the device's records from its page's level, and keep every trace then
            const local = LineExporter.at(source.version, request.log);
            const telemetry = await startWorkerTelemetry(
                exporter.options(source, {
                    local,
                    level: request.log === null ? request.logLevel : Level.parse(request.log),
                    meters: () => TelemetryMeterProvider.none(),
                    ...(request.log === null ? {} : { ratio: 1 }),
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
                // open the device's database file in its own scope
                const { name } = request;
                const stored = DeviceRole.objects(objects, DeviceRole.played(request.device));
                const database = await instruments.span("destack.device.database", {}, async () => {
                    const pool = `destack-${request.scope}`;
                    const client = await WasmClient.opfs(name, traced, pool);

                    return connectWasmSqlite(client, DeviceReplica.tables(stored), {
                        name,
                        log: "session",
                        environment: traced,
                    });
                });

                // follow and write each scope over a connection at its own path
                const connection = ObjectConnection.at(request.root, request.scope, {
                    authorize,
                    signing: DeviceRequest.signing(request, traced),
                    environment: traced,
                });

                // serve the device in its own scope, storing the telemetry in it
                const device = await instruments.span("destack.device.client", {}, () =>
                    BrowserDevice.open({
                        database,
                        channel: broadcastChannel(`destack:${name}`, traced),
                        objects: stored,
                        scope: request.scope,
                        caller: request.caller,
                        ...(request.device === undefined ? {} : { device: request.device }),
                        remote: connection,
                        storage: { rows: STORED_ROWS },
                        // store the pages that read changed tables first, until the tab ends the worker
                        beforeApply: async ({ isAdding }) => {
                            if (!isAdding) {
                                const pages = new PageCache(request.root, environment);
                                const { installation, link, caller: user } = request;
                                const running = { installation, link, user };
                                const { signal } = new AbortController();
                                await pages
                                    .renew(running, signal, REQUEST_TIMEOUT_MILLISECONDS)
                                    .catch((error: unknown) => instruments.captureException(error));
                            }
                        },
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
