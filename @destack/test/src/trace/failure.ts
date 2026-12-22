import type { RunnerTestCase } from "vitest";
import { onTestFinished } from "../runner/bun.ts";

/** Trace a test once it fails or times out, before the cleanups that end its work or hang on it. */
export function traceFailure(test: RunnerTestCase, trace: () => Promise<unknown>): void {
    // trace a test as it times out, then any other failed test, once
    let traced: Promise<unknown> | undefined;
    const once = () => (traced ??= trace());
    test.context.signal.addEventListener("abort", () => void once().catch(reportError), {
        once: true,
    });
    onTestFinished(async ({ task }) => {
        if (task.result?.state === "fail") {
            await once();
        }
    });
}
