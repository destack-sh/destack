import { expect, test } from "@destack/test";
import { Notify } from "./notify.ts";

test("end each round's waits together", () => {
    const notify = new Notify();
    const first = notify.signal;
    const reasons: unknown[] = [];
    first.addEventListener("abort", () => reasons.push(first.reason));

    // end the first round, starting a second one that stays open
    notify.notify();
    const second = notify.signal;
    expect({
        isFirstEnded: first.aborted,
        isSecondEnded: second.aborted,
        isNew: second !== first,
        rounds: notify.rounds,
        reasons: reasons.length,
    }).toEqual({ isFirstEnded: true, isSecondEnded: false, isNew: true, rounds: 1, reasons: 1 });
});

test("count rounds", () => {
    const notify = new Notify();
    notify.notify();
    notify.notify();
    notify.notify();
    expect(notify.rounds).toBe(3);
});
