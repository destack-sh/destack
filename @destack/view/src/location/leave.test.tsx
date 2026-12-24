import { expect, test } from "@destack/test";
import { createRoot, createSignal, flush } from "solid-js";
import { createPageLeaveBlocker, isPageLeaveBlocked, makePageLeave } from "./leave.ts";

test("block leaving the page until cleared", () => {
    const clear = makePageLeave();
    const blocked = isPageLeaveBlocked();
    clear();

    expect([blocked, isPageLeaveBlocked()]).toEqual([true, false]);
});

test("block leaving the page", () => {
    const observed = createRoot((disposeRoot) => {
        // block by default and by a false flag
        const results: boolean[] = [];
        const disposeDefault = createRoot((dispose) => {
            createPageLeaveBlocker();

            return dispose;
        });
        results.push(isPageLeaveBlocked());
        disposeDefault();
        results.push(isPageLeaveBlocked());
        createRoot((dispose) => {
            createPageLeaveBlocker(false);
            results.push(isPageLeaveBlocked());
            dispose();
        });

        // block as a signal toggles
        const [isEnabled, setIsEnabled] = createSignal(true, { ownedWrite: true });
        createPageLeaveBlocker(isEnabled);
        for (const next of [true, false, true]) {
            setIsEnabled(next);
            flush();
            results.push(isPageLeaveBlocked());
        }
        disposeRoot();

        return results;
    });

    expect(observed).toEqual([true, false, false, true, false, true]);
});
