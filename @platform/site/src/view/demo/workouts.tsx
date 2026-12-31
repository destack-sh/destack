import { argument, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { createSignal, For, Show, useLocale, useNow } from "@destack/view";
import { BODY_WEIGHTS, bufferOf } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Exercise, Workout } from "./object";
import { ObjectRow, part, RowGroup, RowList } from "./part";

/** The language and the formats of the reader. */
type Reader = ReturnType<ReturnType<typeof useLocale>>;

/** The size of the progress chart's box, wide enough for nine weeks. */
const CHART = { width: 320, height: 130, inset: 14 } as const;

/** The size of a small line in a row. */
const SPARK = { width: 96, height: 24, inset: 3 } as const;

/** The kilograms a press adds to the bar, a pair of the smallest plates. */
const PLATES = 2.5;

/** The milliseconds of rest after a set. */
const REST = 120_000;

/** The weeks the calendar of your workouts shows. */
const WEEKS = 9;

/** The days of a week. */
const WEEK = 7;

/** The kilograms of a ton. */
const TON = 1000;

/** The workouts the log lists under the next one. */
const LATEST = 5;

/** The views of your training log. */
const VIEWS: readonly AppView[] = [
    { name: "log", icon: "dumbbell", title: t.context("title")`Training log` },
    { name: "history", icon: "history", title: t.context("title")`History` },
    { name: "records", icon: "trophy", title: t.context("title")`Records` },
];

/** Draw Workouts: the next one to do set by set, how you progress, and what you did. */
export function Workouts() {
    // tell the next workout from those done
    const demo = useDemo();
    const locale = useLocale();
    const workouts = () => demo().space.workouts.all();
    const next = () => workouts().find(({ isDone }) => !isDone);
    const done = () => workouts().filter(({ isDone }) => isDone);
    const isShown = (view: string) => (demo().view() ?? "log") === view;

    // plan a workout like the last one
    const create = () => {
        // fill the workout
        const { space: store, story } = demo();
        const workout: Workout = {
            type: "workout",
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New workout`),
            day: story.date(3),
            exercises: (done()[0]?.exercises ?? []).map((exercise) => ({ ...exercise, done: 0 })),
            isDone: false,
        };
        store.workouts.add(workout, "first");
        store.log(
            workout.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );
        demo().open(workout);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New workout`, run: create }}
            types={["workout"]}
        >
            <RowList>
                {/* Next workout and progress */}
                <Show when={isShown("log")}>
                    <div {...style.attrs(styles.cards)}>
                        <Show when={next()}>
                            {(workout) => <Session workout={workout()} done={done()} />}
                        </Show>
                        <ProgressCard workouts={done()} />
                    </div>
                </Show>

                {/* Calendar of the workouts */}
                <Show when={isShown("history")}>
                    <Consistency workouts={done()} />
                </Show>

                {/* Records */}
                <Show when={isShown("records")}>
                    <Records workouts={done()} />
                </Show>

                {/* Workouts done */}
                <Show when={!isShown("records")}>
                    <RowGroup count={done().length}>
                        {locale().render(t.context("title")`Done`)}
                    </RowGroup>
                    <For
                        each={isShown("log") ? done().slice(0, LATEST) : done()}
                        keyed={({ id }) => id}
                    >
                        {(workout) => (
                            <ObjectRow object={workout()}>
                                <Icon
                                    icon="circle-check"
                                    xstyle={styles.done(swatches.pink.mark)}
                                />
                                <span {...style.attrs(part.line, part.fixed)}>
                                    {workout().title}
                                </span>
                                <span {...style.attrs(text.xs, part.quiet, part.line, part.grow)}>
                                    {workout()
                                        .exercises.map(({ name }) => name)
                                        .join(", ")}
                                </span>
                                <span {...style.attrs(text.xs, part.fixed, part.wide)}>
                                    {tonsOf(workout(), locale())}
                                </span>
                                <span
                                    {...style.attrs(text.xs, part.quiet, part.fixed, styles.date)}
                                >
                                    {locale().plainDate(workout().day, {
                                        month: "short",
                                        day: "numeric",
                                    })}
                                </span>
                            </ObjectRow>
                        )}
                    </For>
                </Show>
            </RowList>
        </AppFrame>
    );
}

/** Draw a square for each day of the last weeks, filled for a workout, under your totals. */
function Consistency(properties: { readonly workouts: readonly Workout[] }) {
    // find the workout of a day, from the week's Monday
    const demo = useDemo();
    const locale = useLocale();
    const workoutOn = (week: number, day: number) => {
        const date = demo().story.date(day - WEEK * (WEEKS - 1 - week));

        return properties.workouts.find((workout) => workout.day === date);
    };
    const tons = () =>
        properties.workouts.reduce((sum, workout) => sum + volumeOf(workout), 0) / TON;

    return (
        <div {...style.attrs(styles.history)}>
            {/* Totals */}
            <div {...style.attrs(styles.totals)}>
                <Figure
                    value={locale().number(properties.workouts.length)}
                    label={t.context("label")`workouts`}
                />
                <Figure value={locale().number(WEEKS - 1)} label={t`weeks in a row`} />
                <Figure
                    value={locale().number(tons(), { maximumFractionDigits: 1 })}
                    label={t.context("label")`tons lifted`}
                />
            </div>

            {/* Days */}
            <div {...style.attrs(styles.weeks)}>
                <For each={Array.from({ length: WEEKS }, (_, week) => week)}>
                    {(week) => (
                        <span {...style.attrs(styles.week)}>
                            <For each={Array.from({ length: WEEK }, (_, day) => day)}>
                                {(day) => (
                                    <span
                                        {...style.attrs(
                                            styles.square,
                                            workoutOn(week, day) !== undefined &&
                                                styles.filled(swatches.pink.solid),
                                        )}
                                    />
                                )}
                            </For>
                        </span>
                    )}
                </For>
            </div>
        </div>
    );
}

/** Draw a number over what it counts. */
function Figure(properties: { readonly value: string; readonly label: Message }) {
    const locale = useLocale();

    return (
        <span {...style.attrs(styles.total)}>
            <span {...style.attrs(styles.figure)}>{properties.value}</span>
            <span {...style.attrs(text.xs, part.quiet)}>{locale().render(properties.label)}</span>
        </span>
    );
}

/** Draw the most you lifted in each exercise, beside how it went there. */
function Records(properties: { readonly workouts: readonly Workout[] }) {
    const locale = useLocale();

    return (
        <>
            <RowGroup count={exercisesOf(properties.workouts).length}>
                {locale().render(t.context("title")`Records`)}
            </RowGroup>
            <For each={exercisesOf(properties.workouts)}>
                {(name) => {
                    const weights = () => weightsOf(properties.workouts, name);

                    return (
                        <div {...style.attrs(styles.record)}>
                            <Icon icon="trophy" xstyle={styles.trophy(swatches.yellow.mark)} />
                            <span {...style.attrs(part.line, part.grow)}>{name}</span>
                            <svg
                                viewBox={`0 0 ${String(SPARK.width)} ${String(SPARK.height)}`}
                                fill="none"
                                aria-hidden="true"
                                {...style.attrs(styles.spark)}
                            >
                                <path
                                    d={`M${lineOf(weights(), SPARK).join("L")}`}
                                    stroke={swatches.pink.solid}
                                    stroke-width="2"
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                />
                            </svg>
                            <span {...style.attrs(text.xs, styles.gain(swatches.green.text))}>
                                {changeOf(weights(), locale())}
                            </span>
                            <span {...style.attrs(styles.name, styles.best)}>
                                {`${locale().number(Math.max(...weights()))} kg`}
                            </span>
                        </div>
                    );
                }}
            </For>
        </>
    );
}

/** Draw the next workout: the weight of each exercise, a circle for each set, and your rest. */
function Session(properties: { readonly workout: Workout; readonly done: readonly Workout[] }) {
    // count the sets
    const demo = useDemo();
    const locale = useLocale();
    const count = (read: (exercise: Exercise) => number) =>
        properties.workout.exercises.reduce((sum, exercise) => sum + read(exercise), 0);
    const all = () => count(({ sets }) => sets);
    const ticked = () => count(({ done }) => done);

    // read the weight of an exercise last time
    const lastOf = (name: string) => weightsOf(properties.done, name).at(-1) ?? 0;

    // count the rest down from the last set
    const now = useNow({ seconds: 1 });
    const [rested, setRested] = createSignal<number | undefined>(undefined);
    const rest = () => {
        const until = rested();
        const left = until === undefined ? 0 : until - (now() ?? 0);

        return left > 0 ? Math.min(left, REST) : undefined;
    };

    // change an exercise
    const change = (at: number, fields: (exercise: Exercise) => Partial<Exercise>) => {
        demo().space.workouts.update(properties.workout.id, {
            exercises: properties.workout.exercises.map((exercise, index) =>
                index === at ? { ...exercise, ...fields(exercise) } : exercise,
            ),
        });
    };

    // fill the sets up to the one clicked and rest, or empty the last one
    const tick = (at: number, set: number) => {
        const isUndone = properties.workout.exercises[at]?.done === set;
        change(at, () => ({ done: isUndone ? set - 1 : set }));
        setRested(isUndone ? undefined : (now() ?? 0) + REST);
    };

    // finish the workout, all its sets done
    const finish = () => {
        setRested(undefined);
        demo().space.workouts.update(properties.workout.id, {
            isDone: true,
            day: demo().story.date(0),
        });
        demo().space.log(
            properties.workout.id,
            "florian",
            locale().render(t.context("label")`finished this`),
        );
    };

    return (
        <section
            data-note="session"
            data-object={properties.workout.id}
            {...style.attrs(styles.card)}
        >
            {/* Title, day and the sets done */}
            <span {...style.attrs(styles.head)}>
                <span {...style.attrs(styles.name, part.grow)}>{properties.workout.title}</span>
                <span {...style.attrs(text.xs, part.quiet)}>
                    {locale().plainDate(properties.workout.day, {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                    })}
                </span>
            </span>
            <span {...style.attrs(styles.track)}>
                <span
                    {...style.attrs(
                        styles.reached(`${String((100 * ticked()) / all())}%`, swatches.pink.solid),
                    )}
                />
            </span>

            {/* Exercises */}
            <For each={properties.workout.exercises} keyed={({ name }) => name}>
                {(exercise, index) => (
                    <div {...style.attrs(styles.exercise)}>
                        {/* Name, and whether it is a record */}
                        <span {...style.attrs(styles.about)}>
                            <span {...style.attrs(part.line)}>{exercise().name}</span>
                            <Show when={exercise().weight > lastOf(exercise().name)}>
                                <Icon
                                    icon="trophy"
                                    size={14}
                                    xstyle={styles.trophy(swatches.yellow.mark)}
                                />
                            </Show>
                        </span>

                        {/* Weight */}
                        <Show when={exercise().weight > 0}>
                            <span {...style.attrs(styles.weight)}>
                                <Button
                                    isIconOnly
                                    size="sm"
                                    variant="ghost"
                                    aria-label={locale().render(t.context("action")`Less weight`)}
                                    onClick={() =>
                                        change(index(), ({ weight: lifted }) => ({
                                            weight: Math.max(PLATES, lifted - PLATES),
                                        }))
                                    }
                                >
                                    <Icon icon="minus" />
                                </Button>
                                <span {...style.attrs(styles.kilograms)}>
                                    {`${locale().number(exercise().weight)} kg`}
                                </span>
                                <Button
                                    isIconOnly
                                    size="sm"
                                    variant="ghost"
                                    aria-label={locale().render(t.context("action")`More weight`)}
                                    onClick={() =>
                                        change(index(), ({ weight: lifted }) => ({
                                            weight: lifted + PLATES,
                                        }))
                                    }
                                >
                                    <Icon icon="plus" />
                                </Button>
                            </span>
                        </Show>

                        {/* Sets */}
                        <span {...style.attrs(styles.sets)}>
                            <For
                                each={Array.from({ length: exercise().sets }, (_, set) => set + 1)}
                            >
                                {(set) => (
                                    <button
                                        type="button"
                                        aria-pressed={set <= exercise().done ? "true" : "false"}
                                        onClick={() => tick(index(), set)}
                                        {...style.attrs(
                                            state.focus,
                                            text.xs,
                                            styles.set,
                                            set <= exercise().done &&
                                                styles.ticked(
                                                    swatches.pink.solid,
                                                    swatches.pink.label,
                                                ),
                                        )}
                                    >
                                        {String(exercise().repetitions)}
                                    </button>
                                )}
                            </For>
                            <Show when={lastOf(exercise().name)}>
                                {(last) => (
                                    <span
                                        title={locale().render(t.context("label")`Last time`)}
                                        {...style.attrs(text.xs, part.quiet, styles.last)}
                                    >
                                        <Icon icon="history" size={12} />
                                        {`${locale().number(last())} kg`}
                                    </span>
                                )}
                            </Show>
                        </span>
                    </div>
                )}
            </For>

            {/* Rest, else finishing */}
            <Show
                when={rest()}
                fallback={
                    <Button
                        size="sm"
                        variant={ticked() === all() ? "default" : "secondary"}
                        disabled={ticked() !== all()}
                        xstyle={styles.finish}
                        onClick={finish}
                    >
                        {ticked() === all()
                            ? locale().render(t.context("action")`Finish workout`)
                            : locale().render(t`${argument("done")} of ${argument("all")} sets`, {
                                  done: String(ticked()),
                                  all: String(all()),
                              })}
                    </Button>
                }
            >
                {(left) => (
                    <button
                        type="button"
                        onClick={() => setRested(undefined)}
                        {...style.attrs(state.focus, styles.rest(swatches.pink.tint))}
                    >
                        <Icon icon="timer" />
                        <span {...style.attrs(part.grow)}>
                            {locale().render(t.context("label")`Rest`)}
                        </span>
                        <span role="timer" {...style.attrs(styles.kilograms)}>
                            {clocked(left())}
                        </span>
                        <span {...style.attrs(text.xs, part.quiet)}>
                            {locale().render(t.context("action")`Skip`)}
                        </span>
                    </button>
                )}
            </Show>
        </section>
    );
}

/** Draw your weight over the weeks, or what you lift in an exercise picked. */
function ProgressCard(properties: { readonly workouts: readonly Workout[] }) {
    // start with your own weight
    const locale = useLocale();
    const demo = useDemo();
    const [picked, setPicked] = createSignal<string | undefined>(undefined);
    const own = () => locale().render(t.context("label")`Body weight`);
    const names = () => [own(), ...exercisesOf(properties.workouts)];
    const shown = () => picked() ?? own();
    const weights = () =>
        shown() === own() ? BODY_WEIGHTS.toReversed() : weightsOf(properties.workouts, shown());

    // draw the weights, and write the first and the last week
    const line = () => lineOf(weights(), CHART);
    const last = () => (line().at(-1) ?? "0 0").split(" ");
    const weekOf = (week: number) =>
        locale().plainDate(demo().story.date(-WEEK * week), { month: "short", day: "numeric" });

    return (
        <section data-note="progress" {...style.attrs(styles.card)}>
            {/* What it is, the weight now, and the change */}
            <span {...style.attrs(styles.total)}>
                <span {...style.attrs(text.xs, part.quiet)}>{shown()}</span>
                <span {...style.attrs(styles.head)}>
                    <span {...style.attrs(styles.figure)}>
                        {`${locale().number(weights().at(-1) ?? 0)} kg`}
                    </span>
                    <span {...style.attrs(text.xs, styles.gain(swatches.green.text))}>
                        {locale().render(t`${argument("change")} in 8 weeks`, {
                            change: changeOf(weights(), locale()),
                        })}
                    </span>
                </span>
            </span>

            {/* Line */}
            <span {...style.attrs(styles.plot)}>
                <svg
                    viewBox={`0 0 ${String(CHART.width)} ${String(CHART.height)}`}
                    fill="none"
                    aria-hidden="true"
                    {...style.attrs(styles.chart)}
                >
                    <path
                        d={`M${line().join("L")}V${String(CHART.height)}H${String(CHART.inset)}Z`}
                        fill={swatches.pink.tint}
                    />
                    <path
                        d={`M${line().join("L")}`}
                        stroke={swatches.pink.solid}
                        stroke-width="3"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    />
                    <circle cx={last()[0]} cy={last()[1]} r="6" fill={swatches.pink.solid} />
                </svg>
                <span {...style.attrs(text.xs, part.quiet, styles.axis)}>
                    <span>{weekOf(WEEKS - 1)}</span>
                    <span>{weekOf(0)}</span>
                </span>
            </span>

            {/* Your weight and the exercises */}
            <span {...style.attrs(styles.picks)}>
                <For each={names()}>
                    {(name) => (
                        <button
                            type="button"
                            aria-pressed={name === shown() ? "true" : "false"}
                            onClick={() => setPicked(name)}
                            {...style.attrs(
                                state.focus,
                                text.xs,
                                styles.pick,
                                name === shown() && styles.picked,
                            )}
                        >
                            {name}
                        </button>
                    )}
                </For>
            </span>
        </section>
    );
}

/** List the exercises with a weight, those of the first workouts first. */
function exercisesOf(workouts: readonly Workout[]): readonly string[] {
    return [
        ...new Set(
            workouts
                .toReversed()
                .flatMap(({ exercises }) =>
                    exercises.filter((each) => each.weight > 0).map(({ name }) => name),
                ),
        ),
    ];
}

/** List the weights of an exercise, the oldest first. */
function weightsOf(workouts: readonly Workout[], exercise: string): readonly number[] {
    return workouts
        .flatMap(({ exercises }) => exercises.filter(({ name }) => name === exercise))
        .map((each) => each.weight)
        .toReversed();
}

/** Write how a weight changed from the first to the last, such as −4.8 kg. */
function changeOf(weights: readonly number[], locale: Reader): string {
    const change = (weights.at(-1) ?? 0) - (weights[0] ?? 0);

    return `${locale.number(change, { maximumFractionDigits: 1, signDisplay: "exceptZero" }).replace("-", "−")} kg`;
}

/** Draw weights as the points of a line in a box, from the lowest to the highest. */
function lineOf(
    weights: readonly number[],
    { width, height, inset }: { width: number; height: number; inset: number },
): readonly string[] {
    // scale the box to them
    const low = Math.min(...weights);
    const range = Math.max(...weights) - low || 1;
    const across = (width - 2 * inset) / Math.max(weights.length - 1, 1);

    return weights.map((lifted, index) => {
        const down = height - inset - ((lifted - low) / range) * (height - 2 * inset);

        return `${(inset + index * across).toFixed(1)} ${down.toFixed(1)}`;
    });
}

/** Add up the kilograms lifted in a workout. */
function volumeOf({ exercises }: Workout): number {
    return exercises.reduce(
        (sum, { weight: lifted, sets, repetitions }) => sum + lifted * sets * repetitions,
        0,
    );
}

/** Write the kilograms lifted in a workout in tons. */
function tonsOf(workout: Workout, locale: Reader): string {
    return `${locale.number(volumeOf(workout) / TON, { maximumFractionDigits: 1 })} t`;
}

/** Write a length in minutes and seconds, such as 1:58. */
function clocked(length: number): string {
    const seconds = Math.ceil(length / 1000);

    return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The styles of Workouts. */
const styles = style.create({
    cards: {
        display: "grid",
        gap: space[3],
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))",
        marginBlockEnd: space[2],
        paddingBlockStart: space[2],
    },
    card: {
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: 1,
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        minInlineSize: 0,
        padding: space[4],
    },
    head: { alignItems: "baseline", display: "flex", gap: space[2] },
    name: { fontWeight: weight.semibold },
    track: {
        backgroundColor: color.muted,
        blockSize: 4,
        borderRadius: radius.full,
        display: "block",
        overflow: "hidden",
    },
    reached: (inlineSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize: "100%",
        borderRadius: radius.full,
        display: "block",
        inlineSize,
    }),
    about: { alignItems: "center", display: "flex", gap: space[1], minInlineSize: 0 },
    trophy: (ink: string) => ({ color: ink, flexShrink: 0 }),
    weight: { alignItems: "center", display: "flex", marginInlineEnd: `calc(-1 * ${space[2]})` },
    kilograms: { fontVariantNumeric: "tabular-nums", fontWeight: weight.semibold },
    last: {
        alignItems: "center",
        display: "flex",
        gap: space[1],
        marginInlineStart: "auto",
        whiteSpace: "nowrap",
    },
    rest: (backgroundColor: string) => ({
        alignItems: "center",
        backgroundColor,
        blockSize: space.controlBase,
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        font: "inherit",
        gap: space[2],
        marginBlockStart: "auto",
        paddingInline: space[3],
        textAlign: "start",
    }),

    // draw the history and the records
    history: {
        alignItems: "center",
        display: "flex",
        flexWrap: "wrap",
        gap: space[5],
        justifyContent: "space-between",
        paddingBlock: space[4],
        paddingInline: space[2],
    },
    totals: { display: "flex", gap: space[5] },
    total: { display: "grid" },
    weeks: { display: "flex", gap: 4 },
    week: { display: "grid", gap: 4 },
    square: {
        backgroundColor: color.muted,
        blockSize: "0.875rem",
        borderRadius: 3,
        inlineSize: "0.875rem",
    },
    filled: (backgroundColor: string) => ({ backgroundColor }),
    done: (ink: string) => ({ color: ink, flexShrink: 0 }),
    date: { minInlineSize: "3rem", textAlign: "end" },
    record: {
        alignItems: "center",
        display: "flex",
        gap: space[3],
        minBlockSize: "2.75rem",
        paddingInline: space[2],
    },
    spark: { blockSize: "1.5rem", flexShrink: 0, inlineSize: "6rem" },
    best: { minInlineSize: "4.5rem", textAlign: "end" },

    exercise: {
        alignItems: "center",
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto",
        rowGap: space[2],
    },
    sets: { alignItems: "center", display: "flex", gap: space[2], gridColumn: "1 / -1" },
    set: {
        backgroundColor: "transparent",
        blockSize: "2rem",
        borderColor: color.border,
        borderRadius: "50%",
        borderStyle: "solid",
        borderWidth: 1.5,
        color: color.mutedForeground,
        cursor: "pointer",
        flexShrink: 0,
        fontWeight: weight.semibold,
        inlineSize: "2rem",
        padding: 0,
    },
    ticked: (backgroundColor: string, label: string) => ({
        backgroundColor,
        borderColor: backgroundColor,
        color: label,
    }),
    finish: { marginBlockStart: "auto" },
    figure: { fontSize: "1.5rem", fontWeight: weight.semibold, lineHeight: 1.2 },
    gain: (ink: string) => ({ color: ink, fontWeight: weight.medium }),
    plot: { display: "grid", gap: space[1], marginBlock: "auto" },
    axis: { display: "flex", justifyContent: "space-between" },
    chart: { blockSize: "auto", display: "block", inlineSize: "100%" },
    picks: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[1],
        marginInline: `calc(-1 * ${space[2]})`,
    },
    pick: {
        backgroundColor: "transparent",
        borderRadius: radius[3],
        borderWidth: 0,
        color: color.mutedForeground,
        cursor: "pointer",
        paddingBlock: space[1],
        paddingInline: space[2],
    },
    picked: { backgroundColor: color.selected, color: color.foreground },
});
