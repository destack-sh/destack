import { Toggle } from "../toggle/index.ts";
import { Choice } from "@destack/object";
import { type Message, t } from "@destack/locale";
import { Duration, schema } from "@destack/schema";
import {
    MOTION_PROPERTIES,
    MotionAnimation,
    MotionProperty,
    MotionTrack,
    type RangeOffset,
    Reference,
    Scroller,
    type Timeline,
    TimelineAxis,
    ViewRange,
} from "@destack/style";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Field, FieldLabel, FieldSeparator } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { NumberInput } from "../value-field/dimension.tsx";
import { ValueSet, ValueSetActions, choices } from "../value-field/group.tsx";
import { TimeInput } from "../value-field/time.tsx";
import { PropertyMenu } from "./frame.tsx";
import { TrackField } from "./track.tsx";
import { ChoiceInput } from "../value-field/input.tsx";
import { ValueField } from "../value-field/value-field.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The timelines a person picks from, titled, each starting as it is first picked. */
export const TIMELINES = {
    time: { title: t.context("option")`Time`, start: { kind: "time" } },
    scroll: {
        title: t.context("option")`Scroll`,
        start: { kind: "scroll", axis: "block", scroller: "nearest" },
    },
    view: {
        title: t.context("option")`View`,
        start: {
            kind: "view",
            axis: "block",
            start: { range: "entry", percent: 0 },
            end: { range: "cover", percent: 50 },
        },
    },
} satisfies Record<Timeline["kind"], { readonly title: Message; readonly start: Timeline }>;

/** The kinds of timeline. */
const TimelineKind = schema.enum(["time", "scroll", "view"]);

/** Which way each iteration of an animation plays. */
const Direction = MotionAnimation.shape.direction;

/** Whether an animation holds its first frame before and its last after. */
const Fill = MotionAnimation.shape.fill;

/** The choices of the value's parts. */
const CHOICES = {
    timeline: choices(TimelineKind.options, TIMELINES),
    direction: choices(Direction.options, {
        normal: { title: t.context("option")`Normal` },
        reverse: { title: t.context("option")`Reverse` },
        alternate: { title: t.context("option")`Alternate` },
        "alternate-reverse": { title: t.context("option")`Alternate reverse` },
    }),
    fill: choices(Fill.options, {
        none: { title: t.context("option")`None` },
        forwards: { title: t.context("option")`Forwards` },
        backwards: { title: t.context("option")`Backwards` },
        both: { title: t.context("option")`Both` },
    }),
    axis: choices(TimelineAxis.options, {
        block: { title: t.context("option")`Vertical` },
        inline: { title: t.context("option")`Horizontal` },
    }),
    scroller: choices(Scroller.options, {
        nearest: { title: t.context("option")`Nearest` },
        root: { title: t.context("option")`Root` },
        self: { title: t.context("option")`Self` },
    }),
    range: choices(ViewRange.options, {
        cover: { title: t.context("option")`Cover` },
        contain: { title: t.context("option")`Contain` },
        entry: { title: t.context("option")`Entry` },
        exit: { title: t.context("option")`Exit` },
        "entry-crossing": { title: t.context("option")`Entry crossing` },
        "exit-crossing": { title: t.context("option")`Exit crossing` },
    }),
};

/** The styles of an animation's field. */
const styles = style.create({
    // a number beside the toggle that repeats it forever
    iterations: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
    },
    // an edge of the view and the share of it a range starts or ends at
    range: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)",
        gap: space[1],
    },
});

/** Render an animation's field: its time, its timeline and its tracks. */
export function AnimationField(properties: {
    /** What the animation is called where no legend shows. */
    readonly "aria-label": string | undefined;
    /** The animation. */
    readonly value: MotionAnimation;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle the animation changing. */
    readonly onValueChange: (value: MotionAnimation) => void;
}): JSX.Element {
    // change the animation, and read its timeline by kind
    const locale = useLocale();
    const change = (next: Partial<MotionAnimation>): void =>
        properties.onValueChange({ ...properties.value, ...next });
    const scroll = () => {
        const timeline = properties.value.timeline;

        return timeline.kind === "scroll" ? timeline : undefined;
    };
    const view = () => {
        const timeline = properties.value.timeline;

        return timeline.kind === "view" ? timeline : undefined;
    };

    // read a finite number of iterations, none where it repeats forever
    const iterations = (): number | undefined => {
        const count = properties.value.iterations;

        return count === "infinite" ? undefined : count;
    };

    // offer the properties no track animates yet
    const free = (): MotionProperty[] =>
        MotionProperty.options.filter(
            (property) => !properties.value.tracks.some((track) => track.property === property),
        );

    return (
        <ValueSet aria-label={properties["aria-label"]}>
            {/* Its time: how long, after what wait, how often and which way, as property rows */}
            <Field orientation="horizontal">
                <FieldLabel>{locale().render(t.context("label")`Duration`)}</FieldLabel>
                <TimeInput
                    mixed={false}
                    aria-label={locale().render(t.context("label")`Duration`)}
                    icon="timer"
                    disabled={properties.disabled}
                    value={properties.value.duration}
                    onValueChange={(duration) => change({ duration })}
                />
            </Field>
            <Field orientation="horizontal">
                <FieldLabel>{locale().render(t.context("label")`Delay`)}</FieldLabel>
                <TimeInput
                    mixed={false}
                    aria-label={locale().render(t.context("label")`Delay`)}
                    icon="hourglass"
                    disabled={properties.disabled}
                    value={properties.value.delay}
                    onValueChange={(delay) => change({ delay })}
                />
            </Field>
            <Field orientation="horizontal">
                <FieldLabel>{locale().render(t.context("label")`Iterations`)}</FieldLabel>
                <div {...style.attrs(styles.iterations)}>
                    <NumberInput
                        mixed={false}
                        aria-label={locale().render(t.context("label")`Iterations`)}
                        min={1}
                        step={1}
                        disabled={
                            properties.disabled === true ||
                            properties.value.iterations === "infinite"
                        }
                        value={iterations() ?? 1}
                        onValueChange={(count) => change({ iterations: count })}
                    >
                        <NumberFieldPrefix>
                            <Icon icon="repeat" />
                        </NumberFieldPrefix>
                        <NumberFieldInput />
                    </NumberInput>
                    <Toggle
                        size="sm"
                        isIconOnly
                        aria-label={locale().render(t.context("action")`Repeat forever`)}
                        pressed={properties.value.iterations === "infinite"}
                        disabled={properties.disabled}
                        onPressedChange={(isForever) =>
                            change({ iterations: isForever ? "infinite" : 1 })
                        }
                    >
                        <Icon icon="infinity" />
                    </Toggle>
                </div>
            </Field>
            <ValueField
                mixed={false}
                label={locale().render(t.context("label")`Direction`)}
                orientation="horizontal"
                required
                disabled={properties.disabled}
                value={properties.value.direction}
                onValueChange={(direction) => change({ direction })}
            >
                {(input) => (
                    <ChoiceInput
                        {...input}
                        choices={CHOICES.direction.map((each) => Choice.of(each, locale()))}
                        onValueChange={(next) => input.onValueChange(Direction.parse(next))}
                    />
                )}
            </ValueField>
            <ValueField
                mixed={false}
                label={locale().render(t.context("label")`Fill`)}
                orientation="horizontal"
                required
                disabled={properties.disabled}
                value={properties.value.fill}
                onValueChange={(fill) => change({ fill })}
            >
                {(input) => (
                    <ChoiceInput
                        {...input}
                        choices={CHOICES.fill.map((each) => Choice.of(each, locale()))}
                        onValueChange={(next) => input.onValueChange(Fill.parse(next))}
                    />
                )}
            </ValueField>

            <FieldSeparator />

            {/* What its progress follows: time, a scroll, or the element's view */}
            <ValueField
                mixed={false}
                label={locale().render(t.context("label")`Timeline`)}
                orientation="horizontal"
                required
                disabled={properties.disabled}
                value={properties.value.timeline.kind}
                onValueChange={(next) => change({ timeline: TIMELINES[next].start })}
            >
                {(input) => (
                    <ChoiceInput
                        {...input}
                        choices={CHOICES.timeline.map((each) => Choice.of(each, locale()))}
                        onValueChange={(next) => input.onValueChange(TimelineKind.parse(next))}
                    />
                )}
            </ValueField>
            <Show when={scroll()}>
                {(timeline) => (
                    <>
                        <ValueField
                            mixed={false}
                            label={locale().render(t.context("label")`Axis`)}
                            orientation="horizontal"
                            required
                            disabled={properties.disabled}
                            value={timeline().axis}
                            onValueChange={(axis) => change({ timeline: { ...timeline(), axis } })}
                        >
                            {(input) => (
                                <ChoiceInput
                                    {...input}
                                    choices={CHOICES.axis.map((each) => Choice.of(each, locale()))}
                                    onValueChange={(next) =>
                                        input.onValueChange(TimelineAxis.parse(next))
                                    }
                                />
                            )}
                        </ValueField>
                        <ValueField
                            mixed={false}
                            label={locale().render(t.context("label")`Scroller`)}
                            orientation="horizontal"
                            required
                            disabled={properties.disabled}
                            value={timeline().scroller}
                            onValueChange={(scroller) =>
                                change({ timeline: { ...timeline(), scroller } })
                            }
                        >
                            {(input) => (
                                <ChoiceInput
                                    {...input}
                                    choices={CHOICES.scroller.map((each) =>
                                        Choice.of(each, locale()),
                                    )}
                                    onValueChange={(next) =>
                                        input.onValueChange(Scroller.parse(next))
                                    }
                                />
                            )}
                        </ValueField>
                    </>
                )}
            </Show>
            <Show when={view()}>
                {(timeline) => (
                    <>
                        <RangeOffsetInput
                            label={t.context("label")`Range start`}
                            offsetLabel={t.context("label")`Range start offset`}
                            value={timeline().start}
                            disabled={properties.disabled}
                            onValueChange={(start) =>
                                change({ timeline: { ...timeline(), start } })
                            }
                        />
                        <RangeOffsetInput
                            label={t.context("label")`Range end`}
                            offsetLabel={t.context("label")`Range end offset`}
                            value={timeline().end}
                            disabled={properties.disabled}
                            onValueChange={(end) => change({ timeline: { ...timeline(), end } })}
                        />
                    </>
                )}
            </Show>

            <FieldSeparator />

            {/* Its tracks, one per property, a menu adding the others */}
            <ValueSet label={locale().render(t.context("label")`Tracks`)}>
                <ValueSetActions>
                    <PropertyMenu
                        label={locale().render(t.context("action")`Add track`)}
                        properties={free()}
                        disabled={properties.disabled}
                        onSelect={(property) =>
                            change({
                                tracks: [...properties.value.tracks, MotionTrack.start(property)],
                            })
                        }
                    />
                </ValueSetActions>
                <For each={properties.value.tracks}>
                    {(track, index) => (
                        <TrackField
                            value={track}
                            disabled={properties.disabled}
                            onValueChange={(next) =>
                                change({ tracks: properties.value.tracks.with(index(), next) })
                            }
                            onRemove={() =>
                                change({ tracks: properties.value.tracks.toSpliced(index(), 1) })
                            }
                        />
                    )}
                </For>
            </ValueSet>
        </ValueSet>
    );
}

/** Render where a view timeline's range starts or ends: a range and a share of it, in one row. */
function RangeOffsetInput(properties: {
    /** What the edge is called. */
    readonly label: Message;
    /** What its share is called. */
    readonly offsetLabel: Message;
    /** The edge. */
    readonly value: RangeOffset;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Handle the edge changing. */
    readonly onValueChange: (value: RangeOffset) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Field orientation="horizontal">
            <FieldLabel>{locale().capitalize(locale().render(properties.label))}</FieldLabel>
            <ValueSet xstyle={styles.range}>
                <ChoiceInput
                    mixed={false}
                    aria-label={locale().capitalize(locale().render(properties.label))}
                    required
                    disabled={properties.disabled}
                    choices={CHOICES.range.map((each) => Choice.of(each, locale()))}
                    value={properties.value.range}
                    onValueChange={(next) =>
                        properties.onValueChange({
                            ...properties.value,
                            range: ViewRange.parse(next),
                        })
                    }
                />
                <NumberInput
                    mixed={false}
                    aria-label={locale().render(properties.offsetLabel)}
                    disabled={properties.disabled}
                    value={properties.value.percent}
                    onValueChange={(percent) =>
                        properties.onValueChange({ ...properties.value, percent })
                    }
                >
                    <NumberFieldPrefix>
                        <Icon icon="percent" />
                    </NumberFieldPrefix>
                    <NumberFieldInput />
                </NumberInput>
            </ValueSet>
        </Field>
    );
}

/** Render a summary of an animation: its properties, then its duration or its timeline. */
export function AnimationSummary(properties: {
    /** The animation. */
    readonly value: MotionAnimation;
}): JSX.Element {
    // name its properties, then its duration or token on time, else its timeline
    const locale = useLocale();
    const titles = (): string =>
        properties.value.tracks
            .map((track) => locale().render(MOTION_PROPERTIES[track.property].title))
            .join(", ");
    const timing = (): string => {
        const { duration, timeline } = properties.value;

        return timeline.kind !== "time"
            ? locale().render(TIMELINES[timeline.kind].title)
            : Reference.is(duration)
              ? Reference.path(duration).join(".")
              : locale().number(Duration.seconds(duration), {
                    style: "unit",
                    unit: "second",
                    unitDisplay: "narrow",
                });
    };

    return <>{[titles(), timing()].filter((part) => part !== "").join(" · ")}</>;
}
