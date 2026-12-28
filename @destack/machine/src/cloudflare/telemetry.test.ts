import { HttpHandler } from "@destack/environment";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TelemetryScope } from "@destack/telemetry";
import { withTelemetry } from "@destack/telemetry/worker";
import machinePackage from "../package.ts";
import { PartitionTelemetry } from "./telemetry.ts";

/** A traces export, read down to its spans' names and attributes. */
const TracesExport = schema.looseObject({
    resourceSpans: schema.array(
        schema.looseObject({
            scopeSpans: schema.array(
                schema.looseObject({
                    spans: schema.array(
                        schema.looseObject({
                            name: schema.string(),
                            attributes: schema.array(
                                schema.looseObject({
                                    key: schema.string(),
                                    value: schema.record(schema.string(), schema.unknown()),
                                }),
                            ),
                        }),
                    ),
                }),
            ),
        }),
    ),
});

test("store the spans of sampled and failed requests", async () => {
    // store exports in a space whose store is traced as well
    const stored: unknown[] = [];
    const settled: Promise<unknown>[] = [];
    const scopes: TelemetryScope[] = [];
    const environment = testHost();
    const observed = {
        space: async () => ({
            observe: async (_: string, body: unknown) => {
                await scopes[0]?.span("example.store", {}, async () => {});
                stored.push(
                    ...TracesExport.parse(body).resourceSpans.flatMap((resource) =>
                        resource.scopeSpans.flatMap((scope) =>
                            scope.spans.map(({ name, attributes }) => [
                                name,
                                attributes
                                    .filter(({ key }) => key === "url.path")
                                    .map(({ value }) => value["stringValue"]),
                            ]),
                        ),
                    ),
                );
            },
        }),
        waitUntil: (operation: Promise<unknown>) => settled.push(operation),
    };

    // answer a sampled, an unsampled and a failed request
    await withTelemetry(
        PartitionTelemetry.options(observed, environment),
        async (telemetry) => {
            // trace the requests and the store on one telemetry
            const scope = TelemetryScope.of(machinePackage, telemetry);
            scopes.push(scope);
            const handler = new HttpHandler(telemetry);
            const answer = (path: string, trace: string, status: number) =>
                handler.answer(
                    new Request(`https://space.example${path}?secret=1`, {
                        headers: { traceparent: `00-0192f3a4b5c60000000000000000000${trace}` },
                    }),
                    undefined,
                    async () => {
                        await scope.span("example.work", {}, async () => {});

                        return new Response(null, { status });
                    },
                );
            await answer("/sampled", "1-00000000000000aa-01", 200);
            await answer("/quiet", "2-00000000000000aa-00", 200);
            await answer("/failed", "3-00000000000000aa-00", 500);
        },
        { waitUntil: (operation) => settled.push(operation) },
        environment,
    );
    while (settled.length > 0) {
        await Promise.all(settled.splice(0));
    }

    // expect the spans of each library
    expect(stored).toEqual([
        ["example.work", []],
        ["example.work", []],
        ["GET", ["/sampled"]],
        ["GET", ["/failed"]],
    ]);
});
