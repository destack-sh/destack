import type { JsonCondition } from "@destack/db";
import { waitAborted } from "@destack/environment";
import { ObjectConnectionState, revision } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { render, testWorld } from "@destack/view/test";
import { ObjectFilter, ObjectFilterDays } from "./index.ts";

/** The answer of a day's count: a number, a failure, or none yet. */
type Answer = number | Error | undefined;

/** Render the days over counts by the day's place, the latest first. */
function openDays(answerOf: (index: number) => Answer) {
    // record the reads that are open, by the first instant of their day
    const { tab } = testWorld();
    const open = new Set<number>();
    const started: number[] = [];
    const count = (filter: JsonCondition) => {
        const start = Number(
            /"gte":(?<start>\d+)/u.exec(JSON.stringify(filter))?.groups?.["start"],
        );
        const connection = new Observable(ObjectConnectionState.online);

        return ObjectQuery.of(revision, { where: filter }, connection, () =>
            Subscription.from<number>({
                ready: Promise.resolve(),
                read: async () => await Promise.resolve(0),
                latest: () => undefined,
                async *watch(signal) {
                    // answer as the day does, then stay open
                    started.push(start);
                    open.add(start);
                    const days = [...new Set(started)].toSorted((one, other) => other - one);
                    const answer = answerOf(days.indexOf(start));
                    if (answer instanceof Error) {
                        throw answer;
                    } else if (answer !== undefined) {
                        const position = { log: "days", epoch: "0", sequence: 0 };
                        yield { value: answer, position, isComplete: true };
                    }
                    await waitAborted(signal);
                },
                close: async () => {
                    open.delete(start);
                    await Promise.resolve();
                },
            }),
        );
    };
    const { container, unmount } = render(
        () => (
            <ObjectFilter filters={[]}>
                <ObjectFilterDays object={revision} field="endedAt" count={count} />
            </ObjectFilter>
        ),
        { environment: tab },
    );
    const labels = () =>
        [...container.querySelectorAll("button")]
            .map((button) => button.getAttribute("aria-label")?.split(", ").at(-1))
            .toReversed();
    const pressed = () =>
        [...container.querySelectorAll("button")]
            .toReversed()
            .flatMap((button, index) =>
                button.getAttribute("aria-pressed") === "true" ? [index] : [],
            );

    return { container, unmount, labels, pressed, open, started };
}

test("count each day once and follow today", async () => {
    const { labels, open, started } = openDays((index) => index);
    await expect.poll(() => labels().at(-1)).toBe("34 changes");

    // close every day but today
    expect([labels().slice(0, 3), started.length, [...open]]).toEqual([
        ["0 changes", "1 change", "2 changes"],
        35,
        [Math.max(...started)],
    ]);
});

test("mark a day whose count fails", async () => {
    // fail the third day, and count the others
    const reported: unknown[] = [];
    const report = globalThis.reportError;
    globalThis.reportError = (error) => void reported.push(error);
    const failure = new Error("the count is broken");
    const { container, labels } = openDays((index) => (index === 2 ? failure : 1));
    await expect.poll(() => labels().at(-1)).toBe("1 change");
    globalThis.reportError = report;
    expect([labels().slice(0, 4), container.querySelectorAll("svg").length, reported]).toEqual([
        ["1 change", "1 change", "Not loaded", "1 change"],
        1,
        [failure],
    ]);
});

test("close the counts with the page", async () => {
    // leave the page while four days and today have no answer
    const { unmount, open, started } = openDays(() => undefined);
    await expect.poll(() => open.size).toBe(5);
    unmount();
    await expect.poll(() => open.size).toBe(0);
    expect(started.length).toBe(5);
});

test("choose and clear days before their counts", async () => {
    // press a day, press it again, then clear another by Escape
    const { container, pressed, open } = openDays(() => undefined);
    await expect.poll(() => open.size).toBe(5);
    const buttons = [...container.querySelectorAll("button")].toReversed();
    const chosen = [
        () => buttons[3]?.click(),
        () => buttons[3]?.click(),
        () => buttons[1]?.click(),
    ].map((press) => {
        press();
        flush();

        return pressed();
    });
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
    buttons[1]?.dispatchEvent(escape);
    flush();
    expect([...chosen, pressed()]).toEqual([[3], [], [1], []]);
});
