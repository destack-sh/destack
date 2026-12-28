import { WorkerdEnvironment } from "@destack/environment/workerd";
import { type Environment, RatioSampler } from "@destack/environment";
import { JsonValue } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { OtlpExporter } from "@destack/telemetry/otlp";
import { Telemetry, TelemetryMeterProvider, type TelemetryOptions } from "@destack/telemetry/sdk";
import {
    BatchSpanProcessor,
    type SpanLimit,
    SpanLimiter,
    TailSampler,
} from "@destack/telemetry/trace";
import type { SpacePartition } from "../space/index.ts";
import machinePackage from "../package.ts";

/** The event of a minute in which a space's spans reach the limit. */
const LIMITED_EVENT = "destack.machine.spans.limited";

/**
 * The spans of its own work that a space stores.
 *
 * A page takes some 30 spans, and 1,000 spans of 1.3 KB a minute are 1.3 MB.
 */
const SPAN_LIMIT: SpanLimit = { trace: 200, minute: 1000 };

/** The object of a partition. */
export interface TracedObject {
    /** Read the space the object serves, absent for an object without one. */
    readonly space: () => Promise<Pick<SpacePartition, "observe"> | undefined>;
    /** Stay up until a promise settles, past the answer that started it. */
    readonly waitUntil: (settled: Promise<unknown>) => void;
}

/** The telemetry of a partition's object. */
export const PartitionTelemetry = {
    /** Build the object's environment on its own telemetry, beside the isolate's. */
    environment(object: TracedObject, system: WorkerdEnvironment): WorkerdEnvironment {
        const options = PartitionTelemetry.options(object, system);

        return WorkerdEnvironment.of(new Telemetry(options, system.telemetry.context, {}, system));
    },

    /** Store the sampled spans in the object's space, and leave log records to the console. */
    options(object: TracedObject, system: Environment): TelemetryOptions {
        // report the failures of the export to the console
        const own = TelemetryScope.of(import.meta.destack.package, system.telemetry);
        const report = (error: Error) => own.captureException(error, { isEscaped: true });

        // store each export through the space
        const exporter = new OtlpExporter((signal, body) => {
            const stored = object.space().then(async (space) => {
                await space?.observe(signal, JsonValue.parse(new TextDecoder().decode(body)));
            });
            object.waitUntil(stored.catch(() => {}));

            return stored;
        }, report);

        // sample, limit and batch the spans
        const lines = WorkerdEnvironment.lines();

        return {
            name: machinePackage.name,
            version: machinePackage.version,
            report,
            meters: () => TelemetryMeterProvider.none(),
            signals: (meters) => {
                // pass the sampled spans within the limit on in batches
                const batch = new BatchSpanProcessor({
                    exporter: exporter.traces,
                    scheduledDelayMillis: OtlpExporter.DEFAULT_DELAY,
                });
                const limiter = new SpanLimiter(batch, SPAN_LIMIT, system.clock, (limit) =>
                    own.log.warn(LIMITED_EVENT, { "destack.telemetry.limit": limit }),
                );
                const tail = new TailSampler(limiter, lines.processor, meters);

                return {
                    traces: {
                        sampler: new RatioSampler(RatioSampler.DEFAULT_RATIO),
                        spanProcessors: [tail.spans, lines.spans],
                    },
                    logs: { processors: [lines.processor] },
                };
            },
        };
    },
};
