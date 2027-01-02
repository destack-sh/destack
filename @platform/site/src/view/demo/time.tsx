import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import {
    type Accessor,
    createMemo,
    createSignal,
    For,
    Match,
    Show,
    Switch,
    untrack,
    useLocale,
    useNow,
} from "@destack/view";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppSection, type AppView } from "./frame";
import { type Author, type Entry, PROJECTS, type Task, type Topic, TOPICS } from "./object";
import { ContactFace, ObjectChip, ObjectRow, part, RowList, TopicIcon } from "./part";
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

/** The hours you plan to work a day, an example goal. */
const GOAL = 5;

/** Who tracks time here. */
const WORKERS = ["florian", "claude"] as const satisfies Author[];

/** The views of your time tracker. */
const VIEWS: readonly AppView[] = [
    { name: "week", icon: "calendar-week", title: t.context("title")`Week` },
    { name: "entries", icon: "list", title: t.context("title")`Entries` },
    { name: "report", icon: "chart-column", title: t.context("title")`Report` },
];

/** The projects, the same as in Tasks. */
const SECTIONS: readonly AppSection[] = [
    {
        title: t.context("title")`Projects`,
        views: PROJECTS.map((topic) => ({
            name: topic,
            icon: TOPICS[topic].icon,
            title: TOPICS[topic].label,
            hue: TOPICS[topic].hue,
        })),
    },
];

/** What a worker tracked, as each view reads it. */
type Tracking = {
    /** The instant shown. */
    readonly now: Accessor<number>;
    /** The entries, newest first. */
    readonly entries: Accessor<readonly Entry[]>;
    /** Measure an entry, up to now while it runs. */
    readonly lengthOf: (entry: Entry) => number;
    /** Add up entries. */
    readonly total: (entries: readonly Entry[]) => number;
    /** Track a task from now on. */
    readonly start: (task: Task) => void;
};

/** Draw Time Tracker: the timer over your week, your entries by day, or a report. */
export function TimeTracker() {
    // count from when the app opened
    const demo = useDemo();
    const locale = useLocale();
    const tick = useNow({ seconds: 1 });
    let opened: number | undefined;
    const now = createMemo(() => {
        // add the time since then to the story's
        const at = tick();
        opened ??= at;

        return demo().story.now + (at === undefined || opened === undefined ? 0 : at - opened);
    });

    // read the entries, and measure them
    const entries = () =>
        demo()
            .space.entries.all()
            .toSorted((one, other) => other.start - one.start);
    const lengthOf = ({ start: from, end }: Entry) => (end ?? now()) - from;
    const total = (some: readonly Entry[]) => some.reduce((sum, entry) => sum + lengthOf(entry), 0);
    const running = () => entries().find(({ end }) => end === null);

    // measure it, zero while nothing runs
    const elapsed = () => {
        const entry = running();

        return entry === undefined ? 0 : lengthOf(entry);
    };

    // stop the entry that runs
    const stop = () => {
        const entry = demo().space.stopTimer(now());
        if (entry !== undefined) {
            demo().space.log(
                entry.id,
                "florian",
                locale().render(t.context("label")`stopped the timer`),
            );
        }
    };

    // start one on a task
    const start = (task: Task) => {
        stop();
        const entry = demo().space.startTimer(task, now());
        demo().space.log(
            entry.id,
            "florian",
            locale().render(t.context("label")`started the timer`),
        );
    };

    // offer your open tasks
    const tasks = () =>
        demo()
            .space.tasks.all()
            .filter(({ state: at }) => at !== "done" && at !== "backlog");
    const tracking: Tracking = { now, entries, lengthOf, total, start };
    const project = () => PROJECTS.find((topic) => topic === demo().view());

    // show the week of one worker
    const [worker, setWorker] = createSignal<Author>("florian");

    return (
        <AppFrame
            views={VIEWS}
            sections={SECTIONS}
            types={["entry"]}
            actions={
                <Show when={(demo().view() ?? "week") === "week"}>
                    <span
                        role="group"
                        aria-label={locale().render(t.context("title")`People`)}
                        {...style.attrs(styles.workers)}
                    >
                        <For each={WORKERS}>
                            {(id) => (
                                <button
                                    type="button"
                                    aria-pressed={worker() === id ? "true" : "false"}
                                    aria-label={demo().space.contacts.find(id)?.title}
                                    onClick={() => setWorker(id)}
                                    {...style.attrs(
                                        state.focus,
                                        styles.worker,
                                        worker() === id && styles.picked,
                                    )}
                                >
                                    <ContactFace id={id} />
                                </button>
                            )}
                        </For>
                    </span>
                </Show>
            }
        >
            {/* Timer */}
            <div data-note="timer" {...style.attrs(styles.timer)}>
                {/* Task, as a menu of the others */}
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button {...attributes} variant="ghost" xstyle={styles.subject} />
                        )}
                    >
                        <Show
                            when={running()}
                            fallback={
                                <span {...style.attrs(part.quiet, part.line)}>
                                    {locale().render(t`What are you working on?`)}
                                </span>
                            }
                        >
                            {(entry) => (
                                <>
                                    <TopicIcon topic={entry().project} />
                                    <span {...style.attrs(part.line, styles.title)}>
                                        {entry().title}
                                    </span>
                                </>
                            )}
                        </Show>
                        <Icon icon="chevron-down" xstyle={part.quiet} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                        <For each={tasks()}>
                            {(task) => (
                                <DropdownMenuItem onSelect={() => start(task)}>
                                    <TopicIcon topic={task.project} />
                                    {task.title}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>

                {/* Clock, at zero while nothing runs */}
                <span
                    role="timer"
                    {...style.attrs(styles.clock, running() === undefined && part.quiet)}
                >
                    {clocked(elapsed())}
                </span>
                <Button
                    isIconOnly
                    aria-label={
                        running() === undefined
                            ? locale().render(t.context("action")`Start`)
                            : locale().render(t.context("action")`Stop`)
                    }
                    xstyle={styles.toggle}
                    onClick={() => {
                        // stop what runs, else go on with the first task
                        const [task] = tasks();
                        if (running() !== undefined) {
                            stop();
                        } else if (task !== undefined) {
                            start(task);
                        }
                    }}
                >
                    <Icon icon={running() === undefined ? "fill/play" : "fill/square"} />
                </Button>
            </div>

            {/* View */}
            <Switch fallback={<Week tracking={tracking} worker={worker()} />}>
                <Match when={demo().view() === "report"}>
                    <Report tracking={tracking} />
                </Match>
                <Match when={demo().view() === "entries" || project() !== undefined}>
                    <Entries tracking={tracking} project={project()} />
                </Match>
            </Switch>
        </AppFrame>
    );
}

/** Draw the week of a worker hour by hour, over the events of your calendar. */
function Week(properties: { readonly tracking: Tracking; readonly worker: Author }) {
    // read the entries and the events of a day
    const demo = useDemo();
    const locale = useLocale();
    const { now, entries, lengthOf, total } = untrack(() => properties.tracking);
    const midnight = (day: number) => demo().story.at(day, wallTimeOf(0));
    const entriesOn = (day: number) =>
        entries().filter(
            ({ by, start }) =>
                by === properties.worker && start >= midnight(day) && start < midnight(day + 1),
        );
    const eventsOn = (day: number) =>
        properties.worker === "florian"
            ? demo()
                  .space.events.all()
                  .flatMap(({ id, title, span: { start, end } }) =>
                      typeof start === "number" &&
                      typeof end === "number" &&
                      start >= midnight(day) &&
                      start < midnight(day + 1) &&
                      end - start > HOUR / 2 &&
                      !entriesOn(day).some((entry) => entry.title === title)
                          ? [{ id, title, start, end }]
                          : [],
                  )
            : [];

    // track an event as you planned it
    const add = (event: { id: string; title: string; start: number; end: number }) => {
        // link the entry to it
        const { space: store } = demo();
        const entry: Entry = {
            type: "entry",
            body: bufferOf(""),
            id: store.newId(),
            title: event.title,
            by: "florian",
            project: "website",
            task: null,
            start: event.start,
            end: event.end,
        };
        store.entries.add(entry);
        store.link(entry.id, event.id);
        store.log(
            entry.id,
            "florian",
            locale().render(t`tracked this from the calendar`),
            "created",
        );
    };

    return (
        <div {...style.attrs(styles.week)}>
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
                        <DayHead day={day} length={total(entriesOn(day))} />
                        <div {...style.attrs(styles.column)}>
                            {/* Events not tracked yet */}
                            <For each={eventsOn(day)} keyed={({ id }) => id}>
                                {(event) => (
                                    <button
                                        type="button"
                                        aria-label={locale().render(
                                            t.context("action")`Track ${argument("title")}`,
                                            { title: event().title },
                                        )}
                                        onClick={() => add(event())}
                                        {...style.attrs(
                                            state.focus,
                                            text.xs,
                                            styles.block(
                                                offsetOf(event().start - midnight(day)),
                                                sizeOf(event().end - event().start),
                                            ),
                                            styles.planned,
                                        )}
                                    >
                                        <span
                                            data-note="planned"
                                            {...style.attrs(part.line, styles.title)}
                                        >
                                            {event().title}
                                        </span>
                                        <Icon icon="plus" size={12} xstyle={styles.add} />
                                    </button>
                                )}
                            </For>

                            {/* Entries */}
                            <For each={entriesOn(day)} keyed={({ id }) => id}>
                                {(entry) => (
                                    <button
                                        type="button"
                                        data-object={entry().id}
                                        onClick={() => demo().open(entry())}
                                        {...style.attrs(
                                            state.focus,
                                            text.xs,
                                            styles.block(
                                                offsetOf(entry().start - midnight(day)),
                                                sizeOf(lengthOf(entry())),
                                            ),
                                            styles.entry(
                                                hueOf(entry()).tint,
                                                hueOf(entry()).tintText,
                                                hueOf(entry()).solid,
                                            ),
                                            entry().end === null && styles.running,
                                        )}
                                    >
                                        <span
                                            {...style.attrs(
                                                styles.title,
                                                lengthOf(entry()) < ROOMY && part.line,
                                            )}
                                        >
                                            {entry().title}
                                        </span>
                                        <Show when={lengthOf(entry()) >= ROOMY}>
                                            <span>{shortened(lengthOf(entry()))}</span>
                                        </Show>
                                    </button>
                                )}
                            </For>

                            {/* Now */}
                            <Show when={day === 0}>
                                <span
                                    {...style.attrs(styles.now(offsetOf(now() - midnight(day))))}
                                />
                            </Show>
                        </div>
                    </div>
                )}
            </For>
        </div>
    );
}

/** Draw the head of a day: its date, the hours, and how much of your goal they are. */
function DayHead(properties: { readonly day: number; readonly length: number }) {
    // measure the hours against the goal
    const demo = useDemo();
    const locale = useLocale();
    const date = () => demo().story.date(properties.day);
    const share = () => Math.min(1, properties.length / (GOAL * HOUR));
    const hue = () => (share() === 1 ? swatches.green.solid : swatches.cyan.solid);

    return (
        <div {...style.attrs(text.xs, styles.date)}>
            <span {...style.attrs(properties.day === 0 ? styles.today : part.quiet)}>
                {locale().plainDate(date(), { weekday: "short" })}{" "}
                {locale().plainDate(date(), { day: "numeric" })}
            </span>
            <span {...style.attrs(styles.sum)}>
                {properties.length === 0 ? "–" : shortened(properties.length)}
            </span>
            <span {...style.attrs(styles.goal)}>
                <span {...style.attrs(styles.reached(percent(share()), hue()))} />
            </span>
        </div>
    );
}

/** Draw the entries by day, those of everyone, and of one project or all. */
function Entries(properties: { readonly tracking: Tracking; readonly project: Topic | undefined }) {
    // group the entries by day
    const demo = useDemo();
    const locale = useLocale();
    const { entries, lengthOf, total, start } = untrack(() => properties.tracking);
    const midnight = (day: number) => demo().story.at(day, wallTimeOf(0));
    const days = () =>
        DAYS.toReversed()
            .map((day) => ({
                day,
                entries: entries().filter(
                    ({ project, start: from }) =>
                        from >= midnight(day) &&
                        from < midnight(day + 1) &&
                        (properties.project === undefined || project === properties.project),
                ),
            }))
            .filter((each) => each.entries.length > 0);

    return (
        <RowList>
            <For each={days()} keyed={({ day }) => day}>
                {(each) => (
                    <>
                        {/* Day and its hours */}
                        <div {...style.attrs(styles.group)}>
                            <span {...style.attrs(part.grow)}>
                                {locale().plainDate(demo().story.date(each().day), {
                                    weekday: "long",
                                    month: "short",
                                    day: "numeric",
                                })}
                            </span>
                            <span {...style.attrs(styles.sum)}>
                                {shortened(total(each().entries))}
                            </span>
                        </div>

                        {/* Entries */}
                        <For each={each().entries} keyed={({ id }) => id}>
                            {(entry) => (
                                <EntryRow
                                    entry={entry()}
                                    length={lengthOf(entry())}
                                    onStart={start}
                                />
                            )}
                        </For>
                    </>
                )}
            </For>
        </RowList>
    );
}

/** Draw an entry as a row: its project, times, worker and length, and a button to go on. */
function EntryRow(properties: {
    readonly entry: Entry;
    readonly length: number;
    readonly onStart: (task: Task) => void;
}) {
    // write its times, and find its task
    const demo = useDemo();
    const locale = useLocale();
    const hour = (at: number) =>
        locale().date(at, { hour: "numeric", minute: "2-digit", timeZone: demo().story.zone });
    const times = () => {
        const { start, end } = properties.entry;

        return `${hour(start)} – ${end === null ? locale().render(t.context("label")`running`) : hour(end)}`;
    };
    const task = () => demo().space.tasks.find(properties.entry.task ?? "");

    return (
        <ObjectRow object={properties.entry}>
            <TopicIcon topic={properties.entry.project} />
            <span {...style.attrs(part.line, part.grow)}>{properties.entry.title}</span>
            <span {...style.attrs(text.xs, part.quiet, part.fixed, part.wide, styles.figures)}>
                {times()}
            </span>
            <ContactFace id={properties.entry.by} />
            <span {...style.attrs(part.fixed, styles.sum, styles.length)}>
                {shortened(properties.length)}
            </span>
            <Show when={task()}>
                {(found) => (
                    <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("action")`Start`)}
                        onClick={(event) => {
                            event.stopPropagation();
                            properties.onStart(found());
                        }}
                    >
                        <Icon icon="play" />
                    </Button>
                )}
            </Show>
        </ObjectRow>
    );
}

/** Draw where the week went: the hours of you and your agents, by day, project and task. */
function Report(properties: { readonly tracking: Tracking }) {
    // share the hours out by worker, day and project
    const demo = useDemo();
    const locale = useLocale();
    const { entries, total } = untrack(() => properties.tracking);
    const midnight = (day: number) => demo().story.at(day, wallTimeOf(0));
    const totalOf = (isCounted: (entry: Entry) => boolean) => total(entries().filter(isCounted));
    const lengthOn = (day: number, project?: Topic) =>
        totalOf(
            (entry) =>
                entry.start >= midnight(day) &&
                entry.start < midnight(day + 1) &&
                (project === undefined || entry.project === project),
        );
    const most = () => Math.max(...DAYS.map((day) => lengthOn(day)), GOAL * HOUR);
    const projects = () =>
        PROJECTS.map((topic) => ({
            topic,
            length: totalOf(({ project }) => project === topic),
        })).toSorted((one, other) => other.length - one.length);

    // list the tasks of a project, the longest first
    const tasksOf = (topic: Topic) =>
        [
            ...Map.groupBy(
                entries().filter(({ project }) => project === topic),
                ({ title }) => title,
            ),
        ]
            .map(([title, some]) => ({ title, first: some[0], length: total(some) }))
            .toSorted((one, other) => other.length - one.length);

    return (
        <RowList>
            {/* Hours of each worker */}
            <div {...style.attrs(styles.figureRow)}>
                <For each={WORKERS}>
                    {(id) => (
                        <div {...style.attrs(styles.person)}>
                            <ContactFace id={id} />
                            <span {...style.attrs(styles.figure)}>
                                {shortened(totalOf(({ by }) => by === id))}
                            </span>
                            <span {...style.attrs(text.xs, part.quiet)}>
                                {demo().space.contacts.find(id)?.title}
                            </span>
                        </div>
                    )}
                </For>
            </div>

            {/* Hours by day */}
            <div {...style.attrs(styles.chart)}>
                <For each={DAYS}>
                    {(day) => (
                        <span {...style.attrs(text.xs, part.quiet, styles.bars)}>
                            <span {...style.attrs(styles.stack)}>
                                <For each={PROJECTS}>
                                    {(topic) => (
                                        <Show when={lengthOn(day, topic) > 0}>
                                            <span
                                                {...style.attrs(
                                                    styles.share(
                                                        percent(lengthOn(day, topic) / most()),
                                                        swatches[TOPICS[topic].hue].solid,
                                                    ),
                                                )}
                                            />
                                        </Show>
                                    )}
                                </For>
                            </span>
                            <span {...style.attrs(styles.sum)}>
                                {lengthOn(day) === 0 ? "–" : shortened(lengthOn(day))}
                            </span>
                            {locale().plainDate(demo().story.date(day), { weekday: "short" })}
                        </span>
                    )}
                </For>
            </div>

            {/* Hours by project and task */}
            <For each={projects()} keyed={({ topic }) => topic}>
                {(each) => (
                    <section {...style.attrs(styles.project)}>
                        {/* Project */}
                        <div {...style.attrs(styles.line)}>
                            <TopicIcon topic={each().topic} />
                            <span {...style.attrs(styles.title, part.grow)}>
                                {locale().render(TOPICS[each().topic].label)}
                            </span>
                            <span {...style.attrs(text.xs, part.quiet)}>
                                {locale().number(each().length / total(entries()), {
                                    style: "percent",
                                })}
                            </span>
                            <span {...style.attrs(styles.sum, styles.length)}>
                                {shortened(each().length)}
                            </span>
                        </div>
                        <span {...style.attrs(styles.goal, styles.meter)}>
                            <span
                                {...style.attrs(
                                    styles.reached(
                                        percent(each().length / total(entries())),
                                        swatches[TOPICS[each().topic].hue].solid,
                                    ),
                                )}
                            />
                        </span>

                        {/* Tasks */}
                        <For each={tasksOf(each().topic)} keyed={({ title }) => title}>
                            {(task) => (
                                <div {...style.attrs(styles.line)}>
                                    <span {...style.attrs(part.line, part.grow)}>
                                        <Show
                                            when={demo().space.tasks.find(task().first?.task ?? "")}
                                            fallback={task().title}
                                        >
                                            {(object) => <ObjectChip object={object()} />}
                                        </Show>
                                    </span>
                                    <span {...style.attrs(part.quiet, styles.figures)}>
                                        {shortened(task().length)}
                                    </span>
                                </div>
                            )}
                        </For>
                    </section>
                )}
            </For>
        </RowList>
    );
}

/** Read the colors of an entry, those of its project in every app. */
function hueOf({ project }: Entry) {
    return swatches[TOPICS[project].hue];
}

/** Write a share as a percentage in CSS. */
function percent(share: number): string {
    return `${String(100 * share)}%`;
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
        // stand no higher than the buttons beside
        lineHeight: 1,
    },
    toggle: { borderRadius: "50%", flexShrink: 0 },
    // leave the clock its room, and line the task up with the page
    subject: {
        flexShrink: 1,
        justifyContent: "start",
        marginInlineEnd: "auto",
        marginInlineStart: `calc(-1 * ${space[2]})`,
        minInlineSize: 0,
        paddingInline: space[2],
    },

    // pick whose week shows
    workers: { display: "flex", gap: 2 },
    worker: {
        backgroundColor: "transparent",
        borderRadius: "50%",
        borderWidth: 0,
        cursor: "pointer",
        opacity: 0.45,
        padding: 2,
    },
    picked: { boxShadow: `0 0 0 2px ${swatch.accentSolid}`, opacity: 1 },

    // set the hours beside the days
    week: {
        display: "flex",
        flexGrow: 1,
        minBlockSize: 0,
        overflowY: "auto",
        paddingBlockEnd: space[3],
        paddingInlineEnd: space[3],
    },
    hours: { flexShrink: 0, inlineSize: "3.25rem", paddingBlockStart: "3.25rem" },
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
        blockSize: "3.25rem",
        display: "grid",
        justifyItems: "center",
        rowGap: 1,
    },
    goal: {
        backgroundColor: color.muted,
        blockSize: 4,
        borderRadius: radius.full,
        display: "block",
        inlineSize: "60%",
        marginBlockStart: 2,
        overflow: "hidden",
    },
    meter: { inlineSize: "100%", marginBlock: space[1] },
    reached: (inlineSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize: "100%",
        borderRadius: radius.full,
        display: "block",
        inlineSize,
    }),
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
    block: (insetBlockStart: string, blockSize: string) => ({
        blockSize,
        borderRadius: radius[2],
        borderWidth: 0,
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
    entry: (backgroundColor: string, ink: string, edge: string) => ({
        backgroundColor,
        boxShadow: `inset 3px 0 0 ${edge}`,
        color: ink,
    }),
    running: { borderEndEndRadius: 0, borderEndStartRadius: 0 },
    // outline what you planned, until you track it
    planned: {
        backgroundColor: "transparent",
        borderColor: {
            default: color.border,
            ":hover": { default: null, [media.hover]: color.mutedForeground },
        },
        borderStyle: "dashed",
        borderWidth: 1.5,
        color: color.mutedForeground,
    },
    add: { insetBlockEnd: 3, insetInlineEnd: 3, position: "absolute" },
    title: { fontWeight: weight.medium, lineHeight: 1.2, overflow: "hidden" },
    now: (insetBlockStart: string) => ({
        backgroundColor: swatch.accentSolid,
        blockSize: 2,
        insetBlockStart,
        insetInline: 0,
        position: "absolute",
    }),

    // draw the entries by day
    group: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.medium,
        minBlockSize: "2.25rem",
        paddingInlineEnd: "3.25rem",
        paddingInlineStart: space[2],
    },
    figures: { fontVariantNumeric: "tabular-nums" },
    length: { minInlineSize: "2.5rem", textAlign: "end" },

    // draw the report
    figureRow: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[6],
        paddingBlock: space[2],
        paddingInline: space[2],
    },
    person: { alignItems: "center", display: "flex", gap: space[2] },
    figure: {
        fontSize: "1.75rem",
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
    bars: { display: "grid", gap: space[1], justifyItems: "center" },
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
    project: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        paddingBlock: space[2],
        paddingInline: space[2],
    },
    line: { alignItems: "center", display: "flex", gap: space[2], minBlockSize: "1.75rem" },
});
