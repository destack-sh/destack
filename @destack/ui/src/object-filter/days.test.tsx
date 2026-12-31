import type { JsonCondition } from "@destack/db";
import { waitAborted } from "@destack/environment";
import { Locale, Localization, t } from "@destack/locale";
import { ObjectConnectionState, revision } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { Duration } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush, LocaleContext } from "@destack/view";
import { MountRoot, render, testMount, testWorld } from "@destack/view/test";
import { ObjectFilter, ObjectFilterDays } from "./index.ts";

/** The answer of a count: the objects of each day by its place, a failure, or none yet. */
type Answer = ((index: number) => number) | Error | undefined;

/** Render the days in Zurich over an answer of the changes and one of the deletions. */
function openDays(
    answers: readonly [all: Answer, removed: Answer],
    { tab }: Pick<ReturnType<typeof testWorld>, "tab"> = testWorld(),
) {
    // record the reads that are open, and the starts of their days
    let open = 0;
    const started: (readonly number[])[] = [];
    const filters: JsonCondition[] = [];
    const count = (starts: readonly number[], filter: JsonCondition) => {
        const connection = new Observable(ObjectConnectionState.online);
        filters.push(filter);
        const isRemoval = JSON.stringify(filter).includes("deletedAt");

        return ObjectQuery.of(revision, { where: filter }, connection, () =>
            Subscription.from<ReadonlyMap<number, number>>({
                ready: Promise.resolve(),
                read: async () => await Promise.resolve(new Map()),
                latest: () => undefined,
                async *watch(signal) {
                    // answer once, then stay open
                    const answer = answers[isRemoval ? 1 : 0];
                    started.push(starts);
                    open += 1;
                    if (answer instanceof Error) {
                        throw answer;
                    } else if (answer !== undefined) {
                        const position = { log: "days", epoch: "0", sequence: 0 };
                        const days = starts.toReversed();
                        const value = new Map(days.map((start, index) => [start, answer(index)]));
                        yield { value, position, isComplete: true };
                    }
                    await waitAborted(signal);
                },
                close: async () => {
                    open -= 1;
                    await Promise.resolve();
                },
            }),
        );
    };
    const removal = { where: { deletedAt: { isNotNull: true } }, title: t`deleted` };
    const { container, unmount } = render(
        () => (
            <LocaleContext
                value={() => Localization.of(Locale.parse("en"), [], { timeZone: "Europe/Zurich" })}
            >
                <MountRoot mount={testMount(null)}>
                    <ObjectFilter filters={[]}>
                        <ObjectFilterDays
                            object={revision}
                            field="endedAt"
                            count={count}
                            removal={removal}
                        />
                    </ObjectFilter>
                </MountRoot>
            </LocaleContext>
        ),
        { environment: tab },
    );
    const labels = () =>
        [...container.querySelectorAll("button[aria-pressed]")]
            .map((button) => {
                // read what the days say while a person is at one
                button.dispatchEvent(new FocusEvent("focus"));
                flush();

                return container.querySelector("[aria-live]")?.textContent;
            })
            .toReversed();
    const pressed = () =>
        [...container.querySelectorAll<HTMLElement>("button[aria-pressed]")]
            .toReversed()
            .flatMap((button, index) =>
                button.getAttribute("aria-pressed") === "true" ? [index] : [],
            );

    return { container, unmount, labels, pressed, open: () => open, started, filters };
}

test("follow two counts of every day", async () => {
    // delete one change of each day but today
    const answers = [(index: number) => index, (index: number) => Math.min(index, 1)] as const;
    const { labels, open, started } = openDays(answers);
    await expect.poll(() => labels().at(-1)).toBe("34 changes1 deleted");

    expect([labels().slice(0, 3), open(), started.map((starts) => starts.length)]).toEqual([
        ["0 changes", "1 change1 deleted", "2 changes1 deleted"],
        2,
        [35, 35],
    ]);
});

test.each([
    { name: "November", days: 40, hours: 25 },
    { name: "April", days: 190, hours: 23 },
])("start days at midnight in $name", async ({ days, hours }) => {
    // open the page within five weeks of the change of time
    const { simulation, tab } = testWorld();
    await simulation.sleep(Duration.milliseconds({ days }));
    const { open, started } = openDays([undefined, undefined], { tab });
    await expect.poll(open).toBe(2);

    // compare each start with the one before
    const [starts = []] = started;
    const lengths = starts
        .slice(1)
        .map((start, index) => (start - (starts[index] ?? start)) / 3_600_000);
    expect(lengths.toSorted((one, other) => one - other)).toEqual(
        [...Array.from({ length: 33 }, () => 24), hours].toSorted((one, other) => one - other),
    );
});

test("retry a failed count", async () => {
    // fail the deletions once
    const answers: [Answer, Answer] = [() => 1, new Error("the count is broken")];
    const { container, labels, open } = openDays(answers);
    const mark = () => container.querySelector<HTMLElement>('[role="alert"]');
    await expect.poll(() => mark()?.getAttribute("aria-label")).toBe("Something went wrong");
    expect(labels().at(-1)).toBeUndefined();

    // press the mark
    answers[1] = () => 0;
    mark()?.click();
    await expect.poll(() => labels().at(-1)).toBe("1 change");
    expect([mark(), open()]).toEqual([null, 2]);
});

test("count from the first day to the end of the last", async () => {
    const { open, started, filters } = openDays([undefined, undefined]);
    await expect.poll(open).toBe(2);
    const [starts = []] = started;
    const range = { gte: starts[0], lte: (starts.at(-1) ?? 0) + 86_400_000 - 1 };
    const within = { AND: [{}, { endedAt: range }] };
    expect(filters).toEqual([within, { AND: [within, { deletedAt: { isNotNull: true } }] }]);
});

test("close the counts with the page", async () => {
    // leave the page before the counts are in
    const { unmount, open } = openDays([undefined, undefined]);
    await expect.poll(open).toBe(2);
    unmount();
    await expect.poll(open).toBe(0);
});

test("choose and clear days before their counts", async () => {
    // press a day, press it again, then clear another by Escape
    const { container, pressed, open } = openDays([undefined, undefined]);
    await expect.poll(open).toBe(2);
    const buttons = [
        ...container.querySelectorAll<HTMLElement>("button[aria-pressed]"),
    ].toReversed();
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
