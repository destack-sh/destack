import { MetricReader } from "@opentelemetry/sdk-metrics";

/** A metric reader collected on demand, as OpenTelemetry's manual reader. */
export class ManualReader extends MetricReader {
    /** Flush nothing, as collections happen on demand. */
    protected override async onForceFlush(): Promise<void> {}

    /** Stop nothing, as no timer runs. */
    protected override async onShutdown(): Promise<void> {}
}
