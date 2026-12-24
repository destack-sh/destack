import type { ExportResult } from "@opentelemetry/core";
import { JsonMetricsSerializer } from "@opentelemetry/otlp-transformer";
import type { Resource } from "@opentelemetry/resources";
import {
    AggregationTemporality,
    AggregationType,
    createDenyListAttributesProcessor,
    InstrumentType,
    MeterProvider,
    PeriodicExportingMetricReader,
    type PushMetricExporter,
    type ResourceMetrics,
    type ViewOptions,
} from "@opentelemetry/sdk-metrics";
import type { TelemetryMeterProvider } from "../sdk/index.ts";
import type { OtlpExporter } from "./exporter.ts";

/** How often metrics export: once a minute, the resolution observability stores points at. */
const METRIC_INTERVAL_MILLISECONDS = 60_000;

/**
 * What an export leaves out: a database's timings by table, about three of four points of a space.
 *
 * Tests and benches read them in the process, and a slow statement still has its span.
 */
const EXPORTED_VIEWS: readonly ViewOptions[] = [
    { instrumentName: "destack.db.*", aggregation: { type: AggregationType.DROP } },
    {
        instrumentName: "db.client.operation.duration",
        aggregation: { type: AggregationType.EXPONENTIAL_HISTOGRAM },
        attributesProcessors: [createDenyListAttributesProcessor(["db.collection.name"])],
    },
];

/** A server realm's metric exporter over OTLP, which makes its meter provider. */
export class OtlpMetricExporter {
    /** The exporter the metrics go out through. */
    readonly exporter: OtlpExporter;

    /** The metric exporter, exporting deltas and histograms as base-2 exponential histograms. */
    readonly metrics: PushMetricExporter = {
        export: (metrics: ResourceMetrics, done: (result: ExportResult) => void) =>
            this.exporter.deliver("metrics", JsonMetricsSerializer.serializeRequest(metrics), done),
        shutdown: () => this.exporter.drain(),
        forceFlush: () => this.exporter.drain(),
        selectAggregationTemporality: () => AggregationTemporality.DELTA,
        selectAggregation: (instrument: InstrumentType) =>
            instrument === InstrumentType.HISTOGRAM
                ? { type: AggregationType.EXPONENTIAL_HISTOGRAM }
                : { type: AggregationType.DEFAULT },
    };

    /** Export a realm's metrics through an exporter. */
    constructor(exporter: OtlpExporter) {
        this.exporter = exporter;
    }

    /** Make a resource's meter provider, exporting its metrics once a minute. */
    provider(resource: Resource): TelemetryMeterProvider {
        return new MeterProvider({
            resource,
            views: [...EXPORTED_VIEWS],
            readers: [
                new PeriodicExportingMetricReader({
                    exporter: this.metrics,
                    exportIntervalMillis: METRIC_INTERVAL_MILLISECONDS,
                }),
            ],
        });
    }
}
