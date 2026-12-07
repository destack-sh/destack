import { expect, test } from "@destack/test";
import { AbortTrace } from "./trace.ts";

test("record nothing while disabled", () => {
    const trace = new AbortTrace();
    const reason = new Error("stopped");
    const stack = reason.stack;
    trace.end(reason, trace.begin());
    expect(reason.stack).toBe(stack);
});

test("show the wait sites in the reason's stack", () => {
    const trace = new AbortTrace();
    trace.enable();
    const reason = new Error("stopped");
    const signal = AbortSignal.abort(reason);

    // end two waits with one reason
    trace.end(reason, "first site");
    expect(() => trace.throwIfAborted(signal, "second site")).toThrow(reason);
    const [, sites] = (reason.stack ?? "").split("\nended waits begun at:\n");
    expect(sites).toBe("first site\n--\nsecond site");
});
