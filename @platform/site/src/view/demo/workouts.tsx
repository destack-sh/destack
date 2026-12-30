import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { createSignal, For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Exercise, Workout } from "./object";
import { ObjectRow, part, RowGroup, RowList } from "./part";

/** The size of the progress chart's box, wide enough for eight weeks. */
const CHART = { width: 320, height: 150, inset: 14 } as const;

/** The views of your training log. */
const VIEWS: readonly AppView[] = [
    { name: "log", icon: "dumbbell", title: t.context("title")`Training log` },
    { name: "planned", icon: "calendar", title: t.context("title")`Planned` },
    { name: "done", icon: "circle-check", title: t.context("title")`Done` },
];

/** Draw Workouts: the next one to tick off set by set, your progress, and those done. */
export function Workouts() {
    // tell the next workout from those done
    const demo = useDemo();
    const locale = useLocale();
    const workouts = () => demo().space.workouts.all();
    const next = () => workouts().find(({ isDone }) => !isDone);
    const done = () => workouts().filter(({ isDone }) => isDone);

    // plan a workout like the last one
    const create = () => {
        // fill the workout
        const { space: store, story } = demo();
        const workout: Workout = {
            type: "workout",
            id: store.newId(),
            title: locale().render(t.context("title")`New workout`),
            day: story.date(3),
            exercises: (done()[0]?.exercises ?? []).map((exercise) => ({ ...exercise, done: 0 })),
            isDone: false,
        };
        store.workouts.add(workout, "first");
        store.log(workout.id, "florian", locale().render(t.context("label")`created this`));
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
                <Show when={demo().view() !== "done"}>
                    <div {...style.attrs(styles.cards)}>
                        <Show when={next()}>{(workout) => <Session workout={workout()} />}</Show>
                        <ProgressCard workouts={done()} />
                    </div>
                </Show>

                {/* Workouts done */}
                <Show when={demo().view() !== "planned"}>
                    <RowGroup count={done().length}>
                        {locale().render(t.context("title")`Done`)}
                    </RowGroup>
                    <For each={done()} keyed={({ id }) => id}>
                        {(workout) => (
                            <ObjectRow object={workout()}>
                                <Icon icon="circle-check" xstyle={part.quiet} />
                                <span {...style.attrs(part.line, part.fixed)}>
                                    {workout().title}
                                </span>
                                <span {...style.attrs(text.xs, part.quiet, part.line, part.grow)}>
                                    {workout()
                                        .exercises.map(({ name }) => name)
                                        .join(", ")}
                                </span>
                                <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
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

/** Draw the next workout: a circle for each set, filled with a click. */
function Session(properties: { readonly workout: Workout }) {
    // count the sets left
    const demo = useDemo();
    const locale = useLocale();
    const isComplete = () => properties.workout.exercises.every(({ sets, done }) => done === sets);

    // fill the sets up to the one clicked, or empty the last one
    const tick = (at: number, set: number) => {
        demo().space.workouts.update(properties.workout.id, {
            exercises: properties.workout.exercises.map((exercise, index) =>
                index === at
                    ? { ...exercise, done: exercise.done === set ? set - 1 : set }
                    : exercise,
            ),
        });
    };

    // finish the workout, all its sets done
    const finish = () => {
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
            {/* Title and day */}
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

            {/* Exercises */}
            <For each={properties.workout.exercises} keyed={({ name }) => name}>
                {(exercise, index) => (
                    <div {...style.attrs(styles.exercise)}>
                        <span {...style.attrs(part.line)}>{exercise().name}</span>
                        <span {...style.attrs(text.xs, part.quiet)}>{loadOf(exercise())}</span>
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
                        </span>
                    </div>
                )}
            </For>

            {/* Finishing */}
            <Button
                size="sm"
                variant={isComplete() ? "default" : "secondary"}
                disabled={!isComplete()}
                xstyle={styles.finish}
                onClick={finish}
            >
                {locale().render(t.context("action")`Finish workout`)}
            </Button>
        </section>
    );
}

/** Draw the weight of an exercise over your workouts, for the exercise picked. */
function ProgressCard(properties: { readonly workouts: readonly Workout[] }) {
    // list the exercises with a weight
    const locale = useLocale();
    const names = () => [
        ...new Set(
            properties.workouts
                .toReversed()
                .flatMap(({ exercises }) =>
                    exercises.filter((each) => each.weight > 0).map(({ name }) => name),
                ),
        ),
    ];
    const [picked, setPicked] = createSignal<string | undefined>(undefined);
    const shown = () => picked() ?? names()[0] ?? "";

    // read its weights and what you gained, the oldest first
    const weights = () =>
        properties.workouts
            .flatMap(({ exercises }) => exercises.filter(({ name }) => name === shown()))
            .map((exercise) => exercise.weight)
            .toReversed();
    const gain = () => (weights().at(-1) ?? 0) - (weights()[0] ?? 0);

    // draw them from the lowest to the highest
    const points = () => {
        // scale the box to them
        const low = Math.min(...weights());
        const range = Math.max(...weights()) - low || 1;
        const across = (CHART.width - 2 * CHART.inset) / Math.max(weights().length - 1, 1);

        return weights().map((lifted, index) => ({
            x: CHART.inset + index * across,
            y:
                CHART.height -
                CHART.inset -
                ((lifted - low) / range) * (CHART.height - 2 * CHART.inset),
        }));
    };
    const line = () => points().map(({ x, y }) => `${String(x)} ${String(y)}`);

    return (
        <section data-note="progress" {...style.attrs(styles.card)}>
            {/* Weight now, and what you gained */}
            <span {...style.attrs(styles.head)}>
                <span {...style.attrs(styles.figure)}>
                    {`${locale().number(weights().at(-1) ?? 0)} kg`}
                </span>
                <span {...style.attrs(text.xs, styles.gain(swatches.green.text))}>
                    {locale().render(t`+${argument("gain")} kg in 8 weeks`, {
                        gain: locale().number(gain()),
                    })}
                </span>
            </span>

            {/* Line */}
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
                <For each={points()}>
                    {({ x, y }, index) => (
                        <circle
                            cx={x}
                            cy={y}
                            r={index() === points().length - 1 ? 6 : 3.5}
                            fill={swatches.pink.solid}
                        />
                    )}
                </For>
            </svg>

            {/* Exercises */}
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

/** Write the weight and the repetitions of an exercise, such as 95 kg × 5. */
function loadOf({ weight: lifted, repetitions }: Exercise): string {
    return lifted === 0
        ? `× ${String(repetitions)}`
        : `${String(lifted)} kg × ${String(repetitions)}`;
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
    exercise: {
        alignItems: "baseline",
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto",
        rowGap: space[2],
    },
    sets: { display: "flex", gap: space[2], gridColumn: "1 / -1" },
    set: {
        backgroundColor: "transparent",
        blockSize: "2rem",
        borderColor: color.border,
        borderRadius: "50%",
        borderStyle: "solid",
        borderWidth: 1.5,
        color: color.mutedForeground,
        cursor: "pointer",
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
    gain: (ink: string) => ({ color: ink }),
    chart: { blockSize: "auto", display: "block", inlineSize: "100%" },
    picks: { display: "flex", flexWrap: "wrap", gap: space[1], marginBlockStart: "auto" },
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
