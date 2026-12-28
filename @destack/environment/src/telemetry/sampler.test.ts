import { expect, test } from "@destack/test";
import { ROOT_CONTEXT } from "@opentelemetry/api";
import { SamplingDecision } from "@opentelemetry/sdk-trace";
import { RatioSampler } from "./sampler.ts";

test("sample root traces", () => {
    // sample a root by the last digits of its identifier
    const sampler = new RatioSampler(0.5);
    const decide = (traceId: string) => sampler.shouldSample(ROOT_CONTEXT, traceId).decision;

    expect([
        decide("0192f3a4b5c60000000000007fffffff"),
        decide("0192f3a4b5c600000000000080000000"),
        new RatioSampler(1).shouldSample(ROOT_CONTEXT, "0192f3a4b5c6000000000000ffffffff").decision,
        new RatioSampler(0).shouldSample(ROOT_CONTEXT, "0192f3a4b5c600000000000000000000").decision,
    ]).toEqual([
        SamplingDecision.RECORD_AND_SAMPLED,
        SamplingDecision.RECORD,
        SamplingDecision.RECORD_AND_SAMPLED,
        SamplingDecision.RECORD,
    ]);
});
