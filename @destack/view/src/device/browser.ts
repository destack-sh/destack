import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { broadcastChannel, connectWasmSqlite, WasmClient } from "@destack/db/browser";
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
import { ScopePath } from "../declare/context.ts";
import { DeviceRequest, DeviceRole } from "../browser/request.ts";
import { PageAuthorization } from "../browser/authorization.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** Serve a package's device from its worker, over the person's database file. */
export function serveDevice(
    objects: readonly ObjectType[],
    scope: DeviceWorkerScope & CaptureScope,
    message: unknown,
    source: PackageVersion,
    loading: { readonly start: number; readonly end: number },
    environment: Environment & Environment<"broadcast" | BrowserCapability>,
): Promise<void> {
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

            // print the device's records to its console too in development, as a page does
            const local = Version.isRelease(source.version)
                ? undefined
                : new LineExporter(LineExporter.console);
            const telemetry = await startWorkerTelemetry(
                exporter.options(source, {
                    local,
                    meters: () => TelemetryMeterProvider.none(),
                }),
                environment,
                scope,
            );
            const traced = { ...environment, telemetry, build: request.build };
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
                        await WasmClient.opfs(name, traced),
                        DeviceReplica.tables(stored),
                        {
                            name,
                            environment: traced,
                        },
                    ),
                );
                await DeviceReplica.migrate(database, request.caller.id, stored);

                // follow and write every scope over one connection to the package's origin, connecting to enclosing homes below its home path
                const connection = ObjectConnection.open({
                    scope: request.caller.id,
                    url: ObjectConnection.url(`${request.root}${ScopePath.of(request.space)}`),
                    homes: (home: string) =>
                        ObjectConnection.open({
                            scope: home,
                            url: ObjectConnection.url(`${request.root}${ScopePath.of(home)}`),
                            authorize,
                            environment: traced,
                        }),
                    authorize,
                    environment: traced,
                });
                const publisher = (followed: string) => connection.at(followed);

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
                        publisher,
                        deliver: (signal, body, abort) =>
                            OtlpExporter.post(target, signal, body, abort),
                        environment: traced,
                    }),
                );
                replica.resolve(device.client);

                return device;
            });

            // fail the stored telemetry's wait once the device cannot open
            opening.catch((error: unknown) => replica.reject(error));

            return await opening;
        },
        message,
    );
}
