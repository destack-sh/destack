import { type Context, trace, TraceFlags } from "@opentelemetry/api";
import { type Sampler, SamplingDecision, type SamplingResult } from "@opentelemetry/sdk-trace";

/** The trailing hexadecimal digits of a trace identifier the decision reads, all random. */
const DECISION_DIGITS = 8;

/** Samples a ratio of root traces, with children following their parent. */
export class RatioSampler implements Sampler {
    /** The ratio of ordinary traces kept by default: 1 in 100, beside every failed or slow one. */
    static readonly DEFAULT_RATIO = 0.01;

    /** The sampled ratio of root traces, from 0 to 1. */
    readonly ratio: number;

    /** Sample a ratio of root traces. */
    constructor(ratio: number) {
        this.ratio = ratio;
    }

    /** Follow a parent's decision, or sample a root whose random bits fall below the ratio. */
    shouldSample(context: Context, traceId: string): SamplingResult {
        // follow the decision of the parent
        const parent = trace.getSpanContext(context);
        if (parent !== undefined) {
            const isSampled = (parent.traceFlags & TraceFlags.SAMPLED) !== 0;

            return {
                decision: isSampled ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.RECORD,
            };
        }

        // sample a root whose random bits fall below the ratio
        const bits = Number.parseInt(traceId.slice(-DECISION_DIGITS), 16);
        const isSampled = bits < this.ratio * 16 ** DECISION_DIGITS;

        return {
            decision: isSampled ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.RECORD,
        };
    }

    /** Describe the sampler. */
    toString(): string {
        return `RatioSampler{${this.ratio}}`;
    }
}
