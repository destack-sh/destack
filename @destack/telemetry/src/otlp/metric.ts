import type { ExportResult } from "@opentelemetry/core";
import { JsonMetricsSerializer } from "@opentelemetry/otlp-transformer";
import type { Resource } from "@opentelemetry/resources";
import {
    AggregationTemporality,
    AggregationType,
    InstrumentType,
    MeterProvider,
    PeriodicExportingMetricReader,
    type PushMetricExporter,
    type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import type { TelemetryMeterProvider } from "../sdk/index.ts";
import type { OtlpExporter } from "./exporter.ts";

/** How often metrics export: once a minute, the resolution observability stores points at. */
const METRIC_INTERVAL_MILLISECONDS = 60_000;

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
            readers: [
                new PeriodicExportingMetricReader({
                    exporter: this.metrics,
                    exportIntervalMillis: METRIC_INTERVAL_MILLISECONDS,
                }),
            ],
        });
    }
}
