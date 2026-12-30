import { t } from "@destack/locale";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { For, Show, useLocale, useNow } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Entry } from "./object";
import { ObjectChip, part, RowGroup, RowList } from "./part";
import { wallTimeOf } from "./story";
import { windows } from "./window.stylex";

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** An hour in milliseconds. */
const HOUR = 60 * MINUTE;

/** The days shown, the last seven up to the story's Monday. */
const DAYS = [-6, -5, -4, -3, -2, -1, 0] as const;

/** The days that stand on a phone. */
const RECENT = 3;

/** The hours of the day the week shows. */
const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17] as const;

/** The height of an hour, in rem. */
const HOUR_SIZE = 2.75;

/** The length from which an entry has room for its time, in milliseconds. */
const ROOMY = 1.25 * HOUR;

/** The hues of the tasks, by the number of each. */
const HUES = ["cyan", "purple", "orange", "pink", "blue", "green"] as const satisfies Hue[];

/** The views of your time tracker. */
const VIEWS: readonly AppView[] = [
    { name: "week", icon: "calendar-days", title: t.context("title")`Week` },
    { name: "report", icon: "chart-column", title: t.context("title")`Report` },
];

/** Draw Time Tracker: the timer over your week hour by hour, or the hours of each task. */
export function TimeTracker() {
    // count from when the app opened
    const demo = useDemo();
    const locale = useLocale();
    const tick = useNow({ seconds: 1 });
    let opened: number | undefined;
    const now = () => {
        // add the time since then to the story's
        const at = tick();
        opened ??= at;

        return demo().story.now + (at === undefined || opened === undefined ? 0 : at - opened);
    };
    const lengthOf = ({ start, end }: Entry) => (end ?? now()) - start;

    // read the entries of a day
    const entries = () => demo().space.entries.all();
    const midnight = (day: number) => demo().story.at(day, wallTimeOf(0));
    const entriesOn = (day: number) =>
        entries().filter(({ start }) => start >= midnight(day) && start < midnight(day + 1));
    const total = (some: readonly Entry[]) => some.reduce((sum, entry) => sum + lengthOf(entry), 0);
    const running = () => entries().find(({ end }) => end === null);

    // stop the entry that runs
    const stop = () => {
        const entry = running();
        if (entry !== undefined) {
            demo().space.entries.update(entry.id, { end: now() });
            demo().space.log(
                entry.id,
                "florian",
                locale().render(t.context("label")`stopped the timer`),
            );
        }
    };

    // start one on a task
    const start = (id: string) => {
        // find the task
        const { space: store } = demo();
        const task = store.tasks.find(id);
        if (task === undefined) {
            return;
        }

        // link the entry to the task
        stop();
        const entry: Entry = {
            type: "entry",
            id: store.newId(),
            title: task.title,
            task: task.id,
            start: now(),
            end: null,
        };
        store.entries.add(entry, "first");
        store.link(entry.id, task.id);
        store.log(entry.id, "florian", locale().render(t.context("label")`started the timer`));
    };

    // share the hours out by task, the longest first
    const tasks = () =>
        [...Map.groupBy(entries(), ({ task }) => task)]
            .map(([id, some]) => ({ id, title: some[0]?.title ?? "", length: total(some) }))
            .toSorted((one, other) => other.length - one.length);
    const busiest = () => Math.max(...DAYS.map((day) => total(entriesOn(day))), HOUR);

    // write a day, such as Mon 28
    const dayOf = (day: number) => ({
        name: locale().plainDate(demo().story.date(day), { weekday: "short" }),
        date: locale().plainDate(demo().story.date(day), { day: "numeric" }),
    });

    return (
        <AppFrame views={VIEWS} types={["entry"]}>
            {/* Timer */}
            <div data-note="timer" {...style.attrs(styles.timer)}>
                <Show
                    when={running()}
                    fallback={
                        <span {...style.attrs(part.quiet, part.grow)}>
                            {locale().render(t`The timer is stopped`)}
                        </span>
                    }
                >
                    {(entry) => (
                        <>
                            <span {...style.attrs(part.grow, part.line)}>
                                <Show when={demo().space.tasks.find(entry().task)}>
                                    {(task) => <ObjectChip object={task()} />}
                                </Show>
                            </span>
                            <span role="timer" {...style.attrs(styles.clock)}>
                                {clocked(lengthOf(entry()))}
                            </span>
                        </>
                    )}
                </Show>
                <Button
                    isIconOnly
                    aria-label={
                        running() === undefined
                            ? locale().render(t.context("action")`Start`)
                            : locale().render(t.context("action")`Stop`)
                    }
                    xstyle={styles.toggle}
                    onClick={() => {
                        if (running() === undefined) {
                            start("TASK-6");
                        } else {
                            stop();
                        }
                    }}
                >
                    <Icon icon={running() === undefined ? "fill/play" : "fill/square"} />
                </Button>
            </div>

            <Show
                when={demo().view() === "report"}
                fallback={
                    <div data-note="week" {...style.attrs(styles.week)}>
                        {/* Hours */}
                        <div {...style.attrs(styles.hours)}>
                            <For each={HOURS}>
                                {(hour) => (
                                    <span {...style.attrs(text.xs, part.quiet, styles.hour)}>
                                        {`${String(hour)}:00`}
                                    </span>
                                )}
                            </For>
                        </div>

                        {/* Days */}
                        <For each={DAYS}>
                            {(day) => (
                                <div {...style.attrs(styles.day, day <= -RECENT && styles.earlier)}>
                                    <div {...style.attrs(text.xs, styles.date)}>
                                        <span
                                            {...style.attrs(day === 0 ? styles.today : part.quiet)}
                                        >
                                            {`${dayOf(day).name} ${dayOf(day).date}`}
                                        </span>
                                        <span {...style.attrs(styles.sum)}>
                                            {entriesOn(day).length === 0
                                                ? "–"
                                                : shortened(total(entriesOn(day)))}
                                        </span>
                                    </div>
                                    <div {...style.attrs(styles.column)}>
                                        <For each={entriesOn(day)} keyed={({ id }) => id}>
                                            {(entry) => (
                                                <button
                                                    type="button"
                                                    data-object={entry().id}
                                                    onClick={() => demo().open(entry())}
                                                    {...style.attrs(
                                                        state.focus,
                                                        text.xs,
                                                        styles.entry(
                                                            offsetOf(entry().start - midnight(day)),
                                                            sizeOf(lengthOf(entry())),
                                                            hueOf(entry().task).tint,
                                                            hueOf(entry().task).tintText,
                                                            hueOf(entry().task).solid,
                                                        ),
                                                    )}
                                                >
                                                    <span {...style.attrs(styles.title)}>
                                                        {entry().title}
                                                    </span>
                                                    <Show when={lengthOf(entry()) >= ROOMY}>
                                                        <span>{shortened(lengthOf(entry()))}</span>
                                                    </Show>
                                                </button>
                                            )}
                                        </For>
                                        <Show when={day === 0}>
                                            <span
                                                {...style.attrs(
                                                    styles.now(offsetOf(now() - midnight(day))),
                                                )}
                                            />
                                        </Show>
                                    </div>
                                </div>
                            )}
                        </For>
                    </div>
                }
            >
                <RowList>
                    {/* Hours by day */}
                    <div {...style.attrs(styles.total)}>
                        <span {...style.attrs(styles.figure)}>{shortened(total(entries()))}</span>
                        <span {...style.attrs(text.xs, part.quiet)}>
                            {locale().render(t`hours in the last 7 days`)}
                        </span>
                    </div>
                    <div {...style.attrs(styles.chart)}>
                        <For each={DAYS}>
                            {(day) => (
                                <span {...style.attrs(text.xs, part.quiet, styles.bars)}>
                                    <span {...style.attrs(styles.stack)}>
                                        <For each={entriesOn(day)} keyed={({ id }) => id}>
                                            {(entry) => (
                                                <span
                                                    {...style.attrs(
                                                        styles.share(
                                                            `${String((100 * lengthOf(entry())) / busiest())}%`,
                                                            hueOf(entry().task).solid,
                                                        ),
                                                    )}
                                                />
                                            )}
                                        </For>
                                    </span>
                                    {dayOf(day).name}
                                </span>
                            )}
                        </For>
                    </div>

                    {/* Hours by task */}
                    <RowGroup count={tasks().length}>
                        {locale().render(t.context("title")`Tasks`)}
                    </RowGroup>
                    <For each={tasks()} keyed={({ id }) => id}>
                        {(task) => (
                            <div {...style.attrs(styles.task)}>
                                <span {...style.attrs(styles.dot(hueOf(task().id).solid))} />
                                <span {...style.attrs(part.line, part.grow)}>{task().title}</span>
                                <span {...style.attrs(styles.sum)}>{shortened(task().length)}</span>
                                <Button
                                    isIconOnly
                                    size="sm"
                                    variant="ghost"
                                    aria-label={locale().render(t.context("action")`Start`)}
                                    onClick={() => start(task().id)}
                                >
                                    <Icon icon="play" />
                                </Button>
                            </div>
                        )}
                    </For>
                </RowList>
            </Show>
        </AppFrame>
    );
}

/** Read the colors of a task by its number, such as those of TASK-5. */
function hueOf(task: string) {
    const number = Number(task.split("-").at(-1));

    return swatches[HUES[number % HUES.length] ?? HUES[0]];
}

/** Measure how far below the first hour a time of the day stands. */
function offsetOf(time: number): string {
    return `${String((time / HOUR - HOURS[0]) * HOUR_SIZE)}rem`;
}

/** Measure the height of a length of time. */
function sizeOf(length: number): string {
    return `${String((length / HOUR) * HOUR_SIZE)}rem`;
}

/** Write a length in milliseconds in hours, minutes and seconds, such as 0:51:07. */
function clocked(length: number): string {
    const seconds = Math.floor(length / 1000) % 60;

    return `${shortened(length)}:${String(seconds).padStart(2, "0")}`;
}

/** Write a length in milliseconds in hours and minutes, such as 0:51. */
function shortened(length: number): string {
    const minutes = Math.floor(length / MINUTE);

    return `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The styles of Time Tracker. */
const styles = style.create({
    timer: {
        alignItems: "center",
        borderBlockEndColor: color.border,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: 1,
        display: "flex",
        flexShrink: 0,
        gap: space[3],
        paddingBlock: space[3],
        paddingInline: space[4],
    },
    clock: {
        fontSize: "1.5rem",
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.semibold,
    },
    toggle: { borderRadius: "50%" },

    // set the hours beside the days
    week: {
        display: "flex",
        flexGrow: 1,
        minBlockSize: 0,
        overflowY: "auto",
        paddingBlockEnd: space[3],
        paddingInlineEnd: space[3],
    },
    hours: { flexShrink: 0, inlineSize: "3.25rem", paddingBlockStart: "2.75rem" },
    hour: {
        blockSize: `${String(HOUR_SIZE)}rem`,
        display: "block",
        fontVariantNumeric: "tabular-nums",
        paddingInlineEnd: space[2],
        textAlign: "end",
        transform: "translateY(-0.5em)",
    },
    day: { flexBasis: 0, flexGrow: 1, minInlineSize: 0 },
    earlier: { display: { default: "block", [windows.narrow]: "none" } },
    date: {
        alignContent: "center",
        blockSize: "2.75rem",
        display: "grid",
        justifyItems: "center",
    },
    today: { color: swatch.accentText, fontWeight: weight.semibold },
    sum: { fontVariantNumeric: "tabular-nums", fontWeight: weight.medium },
    column: {
        backgroundImage: `repeating-linear-gradient(${color.border} 0 1px, transparent 1px ${String(HOUR_SIZE)}rem)`,
        blockSize: `${String(HOURS.length * HOUR_SIZE)}rem`,
        borderInlineStartColor: color.border,
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: 1,
        position: "relative",
    },
    entry: (
        insetBlockStart: string,
        blockSize: string,
        backgroundColor: string,
        ink: string,
        edge: string,
    ) => ({
        backgroundColor,
        blockSize,
        borderRadius: radius[2],
        borderWidth: 0,
        boxShadow: `inset 3px 0 0 ${edge}`,
        color: ink,
        cursor: "pointer",
        display: "flex",
        flexDirection: "column",
        fontVariantNumeric: "tabular-nums",
        insetBlockStart,
        insetInline: 2,
        overflow: "hidden",
        paddingBlock: 3,
        paddingInlineEnd: 4,
        paddingInlineStart: 8,
        position: "absolute",
        textAlign: "start",
    }),
    title: { fontWeight: weight.medium, lineHeight: 1.2, overflow: "hidden" },
    now: (insetBlockStart: string) => ({
        backgroundColor: swatch.accentSolid,
        blockSize: 2,
        insetBlockStart,
        insetInline: 0,
        position: "absolute",
    }),

    // draw the report
    total: { alignItems: "baseline", display: "flex", gap: space[2], paddingInline: space[2] },
    figure: {
        fontSize: "2rem",
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.semibold,
        lineHeight: 1.2,
    },
    chart: {
        display: "grid",
        gap: space[3],
        gridAutoColumns: "minmax(0, 1fr)",
        gridAutoFlow: "column",
        paddingBlock: space[4],
        paddingInline: space[2],
    },
    bars: { display: "grid", gap: space[2], justifyItems: "center" },
    stack: {
        blockSize: "9rem",
        borderRadius: radius[2],
        display: "flex",
        flexDirection: "column-reverse",
        gap: 2,
        inlineSize: "100%",
        maxInlineSize: "3.5rem",
    },
    share: (blockSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize,
        borderRadius: radius[2],
        flexShrink: 0,
    }),
    task: {
        alignItems: "center",
        display: "flex",
        gap: space[3],
        paddingBlock: space[1],
        paddingInline: space[2],
    },
    dot: (backgroundColor: string) => ({
        backgroundColor,
        blockSize: "0.625rem",
        borderRadius: "50%",
        flexShrink: 0,
        inlineSize: "0.625rem",
    }),
});
