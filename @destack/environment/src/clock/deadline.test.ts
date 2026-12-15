import { ROOT_CONTEXT } from "@opentelemetry/api";
import { expect, test } from "@destack/test";
import { Deadline, REQUEST_TIMEOUT_MILLISECONDS, TIMEOUT_HEADER } from "./deadline.ts";
import { SimulatedClock } from "./simulated.ts";
import { yieldToEventLoop } from "./wait.ts";

test("derive deadlines", async () => {
    // start a deadline, derive a tighter and a looser one, and start one its owner cancels
    const clock = new SimulatedClock(1000);
    const deadline = Deadline.after(5000, clock);
    const tighter = deadline.within(2000, clock);
    const looser = deadline.within(9000, clock);
    const cancel = new AbortController();
    const cancelled = Deadline.after(5000, clock, cancel.signal);
    cancel.abort();

    // pass the tighter deadline
    clock.advance(2000);
    await yieldToEventLoop();

    // expect the looser one to keep the first deadline, and only passed or cancelled ones to abort
    expect({
        at: [deadline.at, tighter.at, looser.at],
        remaining: [deadline.remaining(), tighter.remaining()],
        aborted: [deadline.signal.aborted, tighter.signal.aborted, cancelled.signal.aborted],
    }).toEqual({
        at: [6000, 3000, 6000],
        remaining: [3000, 0],
        aborted: [false, true, true],
    });
});

test("set deadlines in contexts and write them in headers", () => {
    // set a deadline in a context, and start a request's where none is set
    const clock = new SimulatedClock(1000);
    const deadline = Deadline.after(2000, clock);
    const context = Deadline.set(ROOT_CONTEXT, deadline);
    const started = Deadline.request(ROOT_CONTEXT, clock);

    // write its time left, and read headers back, refusing a malformed one
    const headers = new Headers();
    deadline.write(headers);
    const read = [headers, new Headers({ [TIMEOUT_HEADER]: "-5" }), new Headers()].map((each) =>
        Deadline.read(each),
    );

    expect({
        isSet: Deadline.get(context) === deadline,
        isUnset: Deadline.get(ROOT_CONTEXT) === undefined,
        started: started.at,
        header: headers.get(TIMEOUT_HEADER),
        read,
    }).toEqual({
        isSet: true,
        isUnset: true,
        started: 1000 + REQUEST_TIMEOUT_MILLISECONDS,
        header: "2000",
        read: [2000, undefined, undefined],
    });
});

test("tell a passed deadline from a cancel", async () => {
    // pass one deadline, and cancel another
    const clock = new SimulatedClock(1000);
    const passed = Deadline.after(100, clock);
    const cancel = new AbortController();
    const cancelled = Deadline.after(100, clock, cancel.signal);
    cancel.abort();
    clock.advance(100);
    await yieldToEventLoop();

    expect([Deadline.isPassed(passed.signal), Deadline.isPassed(cancelled.signal)]).toEqual([
        true,
        false,
    ]);
});

test("race work against a deadline", async () => {
    // race work that ends in time, work that does not, and work its owner cancels
    const clock = new SimulatedClock(1000);
    const cancel = new AbortController();
    const ended = Deadline.after(5000, clock).race(Promise.resolve("late"), "the work is late");
    const late = Deadline.after(5000, clock).race(new Promise(() => {}), "the work is late");
    const cancelled = Deadline.after(5000, clock, cancel.signal).race(new Promise(() => {}), "");
    const settled = Promise.allSettled([ended, late, cancelled]);
    cancel.abort(new Error("cancelled"));
    clock.advance(5000);

    // expect the work's own value, a timeout saying what passed, and the cancel's reason
    const [value, timeout, reason] = await settled;
    const reasons = [timeout, reason].map((each) =>
        each.status === "rejected" && each.reason instanceof Error
            ? [each.reason.name, each.reason.message]
            : [],
    );
    expect({ value, reasons }).toEqual({
        value: { status: "fulfilled", value: "late" },
        reasons: [
            ["TimeoutError", "the work is late"],
            ["Error", "cancelled"],
        ],
    });
});
