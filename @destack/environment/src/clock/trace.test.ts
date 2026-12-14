import { expect, test } from "@destack/test";
import { AbortTrace } from "./trace.ts";

test("record nothing while disabled", () => {
    const trace = new AbortTrace();
    const reason = new Error("stopped");
    const stack = reason.stack;
    trace.end(reason, trace.begin());
    expect(trace.begin()).toBeUndefined();
    expect(reason.stack).toBe(stack);
});

test("show the wait sites in the reason's stack", () => {
    const trace = new AbortTrace();
    trace.enable();
    const reason = new Error("stopped");
    const stack = reason.stack;
    const signal = AbortSignal.abort(reason);
    const first = new Error("first");
    const second = new Error("second");

    // end two waits with one reason
    trace.end(reason, first);
    expect(() => trace.throwIfAborted(signal, second)).toThrow(reason);

    // show both sites below the reason's own stack, in ending order
    const sites = [first, second].map((site) => AbortTrace.format(site)).join("\n--\n");
    expect(reason.stack).toBe(`${stack}\nended waits begun at:\n${sites}`);
});

test("show where a timeout signal was created", () => {
    const trace = new AbortTrace();
    trace.enable();
    const reason = new Error("signal timed out");
    const stack = reason.stack;
    const made = new Error("made");
    const ended = new Error("ended");

    // time out a signal created at one site, ending a wait at another
    trace.create(reason, made);
    trace.end(reason, ended);

    // show the site that created it, then the wait it ended
    const sections = [
        `\ntimed out a signal created at:\n${AbortTrace.format(made)}`,
        `\nended waits begun at:\n${AbortTrace.format(ended)}`,
    ];
    expect(reason.stack).toBe(`${stack}${sections.join("")}`);
});

test("replace the whole stack on a write", () => {
    const trace = new AbortTrace();
    trace.enable();
    const reason = new Error("stopped");
    trace.end(reason, new Error("wait"));
    reason.stack = "replaced";
    expect(reason.stack).toBe("replaced");
});
