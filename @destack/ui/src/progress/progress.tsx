import type { NumberFormat } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createUniqueId,
    type JSX,
    omit,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { CollectionBuilder } from "../collection/index.ts";
import { contentOr, type ElementProperties, renderElement, type Render } from "../render/index.ts";

/** The maximum of a progress bar that sets none. */
const MAXIMUM = 100;

/** The ring of a progress circle in its 20 by 20 view box. */
const RING = { cx: "10", cy: "10", r: "8", "stroke-width": "2" } as const;

/** The share an indeterminate circle shows as it turns. */
const TURNING_SHARE = 0.25;

/** The sweep an indeterminate range repeats while the work has no known length. */
const sweep = style.keyframes({
    "0%": { transform: "translateX(-100%)" },
    "100%": { transform: "translateX(250%)" },
});

/** The turn an indeterminate circle repeats while the work has no known length. */
const turn = style.keyframes({
    from: { transform: "rotate(-90deg)" },
    to: { transform: "rotate(270deg)" },
});

/** The styles of a progress bar and its range. */
const styles = style.create({
    progress: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto",
        alignItems: "baseline",
        rowGap: space[2],
        columnGap: space[2],
        width: "100%",
    },
    label: {
        gridColumn: "1",
        minWidth: 0,
        fontWeight: weight.medium,
    },
    track: {
        gridColumn: "1 / -1",
        outlineStyle: { default: "none", [media.forcedColors]: "solid" },
        outlineWidth: stroke.border,
        outlineOffset: `calc(-1 * ${stroke.border})`,
        position: "relative",
        display: "block",
        width: "100%",
        height: space[2],
        overflow: "hidden",
        borderRadius: radius.full,
        backgroundColor: color.muted,
    },
    range: {
        display: "block",
        width: "100%",
        height: "100%",
        backgroundColor: { default: swatch.accentMark, [media.forcedColors]: "Highlight" },
        transitionProperty: "transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    value: {
        gridColumn: "2",
        justifySelf: "end",
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    circle: {
        display: "block",
        width: "100%",
        height: "100%",
        fill: "none",
        stroke: { default: "currentColor", [media.forcedColors]: "CanvasText" },
        transform: "rotate(-90deg)",
    },
    turning: {
        animationName: { default: turn, [media.motionReduce]: "none" },
        animationDuration: `calc(2 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
    // the whole ring, in its range's color, faint enough to set the range apart on any surface
    circleTrack: {
        stroke: { default: "currentColor", [media.forcedColors]: "GrayText" },
        strokeOpacity: { default: 0.25, [media.forcedColors]: 1 },
    },
    circleRange: {
        transitionProperty: "stroke-dashoffset",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    indeterminate: {
        width: "40%",
        animationName: sweep,
        animationDuration: `calc(3 * ${motion.durationLong})`,
        animationTimingFunction: motion.easingStandard,
        animationIterationCount: "infinite",
    },
});

/** The share of a progress bar's range that is filled. */
const fills = style.create({
    fill: (share: number) => ({ transform: `translateX(-${String(100 - share)}%)` }),
    arc: (share: number) => ({ strokeDashoffset: `calc(1 - ${String(share)})` }),
});

/** The state of a progress bar: running without a known value, running, or done. */
export type ProgressState = "indeterminate" | "loading" | "complete";

/** The value and maximum of the nearest progress bar, which its range reads. */
interface ProgressControl {
    /** The value, undefined while indeterminate. */
    readonly value: Accessor<number | undefined>;
    /** The maximum. */
    readonly max: Accessor<number>;
    /** The share done, between 0 and 1, undefined while indeterminate. */
    readonly share: Accessor<number | undefined>;
    /** The value as it is written, undefined while indeterminate. */
    readonly written: Accessor<string | undefined>;
    /** Label the bar by an element until it unmounts. */
    readonly addLabel: (id: string) => void;
    /** The state. */
    readonly state: Accessor<ProgressState>;
}

/** The nearest progress bar, null outside one. */
const ProgressContext = createContext<ProgressControl | null>(null);

/** The properties of a progress bar, the native element's attributes included. */
export interface ProgressProperties extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> {
    /** The work done, between 0 and the maximum, indeterminate when absent. */
    readonly value?: number | undefined;
    /** The value no work is done at, 0 by default. */
    readonly min?: number;
    /** The work there is, 100 by default. */
    readonly max?: number;
    /** How the value is written, the share done in percent by default. */
    readonly format?: NumberFormat;
    /** Describe the value for assistive technology, its percentage by default. */
    readonly getValueLabel?: (value: number, max: number) => string;
    /** The StyleX styles applied after the progress bar's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of a progress bar's range, the native element's attributes included. */
export type ProgressRangeProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render progress as a bar, with the label and the value composed in it. */
export function Progress(properties: ProgressProperties): JSX.Element {
    // clamp the value to the range and read the state it puts the bar in
    const locale = useLocale();
    const rest = omit(properties, "value", "min", "max", "format", "getValueLabel", "children");
    const labels = new CollectionBuilder<string>();
    const min = (): number => properties.min ?? 0;
    const max = (): number => maximumOf(min(), properties.max);
    const value = (): number | undefined =>
        properties.value === undefined
            ? undefined
            : Math.min(Math.max(properties.value, min()), max());
    const share = (): number | undefined => {
        const current = value();

        return current === undefined ? undefined : (current - min()) / (max() - min());
    };
    const state = (): ProgressState => {
        const current = value();

        return current === undefined ? "indeterminate" : current === max() ? "complete" : "loading";
    };

    // write the value, the share done without a format
    const written = (): string | undefined => {
        const current = value();
        if (current === undefined) {
            return undefined;
        }

        return properties.format === undefined
            ? locale().number(share() ?? 0, { style: "percent" })
            : locale().number(current, properties.format);
    };
    const label = (): string | undefined => {
        const current = value();

        return current === undefined
            ? undefined
            : (properties.getValueLabel?.(current, max()) ?? written());
    };

    return (
        <ProgressContext
            value={{ value, max, share, written, state, addLabel: (id) => void labels.add(id) }}
        >
            {renderElement("div", "progress", rest, styles.progress, {
                role: "progressbar" as const,
                get "aria-valuemin"() {
                    return min();
                },
                get "aria-valuemax"() {
                    return max();
                },
                get "aria-valuenow"() {
                    return value();
                },
                get "aria-valuetext"() {
                    return label();
                },
                get "aria-labelledby"() {
                    return labels.items().at(-1);
                },
                get "data-indeterminate"() {
                    return state() === "indeterminate" ? "" : undefined;
                },
                get "data-progressing"() {
                    return state() === "loading" ? "" : undefined;
                },
                get "data-complete"() {
                    return state() === "complete" ? "" : undefined;
                },
                get "data-value"() {
                    return value();
                },
                get "data-max"() {
                    return max();
                },
                get children() {
                    return contentOr(properties, () => <ProgressTrack />);
                },
            })}
        </ProgressContext>
    );
}

/** Read the nearest progress bar, refusing a part outside one. */
function useProgress(): ProgressControl {
    const progress = useContext(ProgressContext);
    if (progress === null) {
        throw new TypeError("a progress part needs a progress bar around it");
    }

    return progress;
}

/** Render the label of the nearest progress bar, which names it. */
export function ProgressLabel(
    properties: Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class"> & ElementProperties,
): JSX.Element {
    // label the bar until it unmounts
    const progress = useProgress();
    const given = untrack(() => properties.id);
    const id = typeof given === "string" ? given : createUniqueId();
    progress.addLabel(id);

    return renderElement("span", "progress-label", properties, [text.sm, styles.label], { id });
}

/** Render the track of the nearest progress bar around its range. */
export function ProgressTrack(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> & ElementProperties,
): JSX.Element {
    const rest = omit(properties, "children");

    return renderElement("div", "progress-track", rest, styles.track, {
        get children() {
            return contentOr(properties, () => <ProgressRange />);
        },
    });
}

/** Render the filled part of the nearest progress bar, sweeping across it while indeterminate. */
export function ProgressRange(properties: ProgressRangeProperties): JSX.Element {
    const progress = useProgress();
    return renderElement(
        "div",
        "progress-range",
        properties,
        () => [
            styles.range,
            progress.share() === undefined
                ? styles.indeterminate
                : fills.fill((progress.share() ?? 0) * 100),
        ],
        {
            get "data-indeterminate"() {
                return progress.state() === "indeterminate" ? "" : undefined;
            },
            get "data-progressing"() {
                return progress.state() === "loading" ? "" : undefined;
            },
            get "data-complete"() {
                return progress.state() === "complete" ? "" : undefined;
            },
            get "data-value"() {
                return progress.value();
            },
            get "data-max"() {
                return progress.max();
            },
        },
    );
}

/** The properties of a progress circle's element, the native element's attributes included. */
export type ProgressCircleProperties<Tag extends "svg" | "circle"> = Omit<
    JSX.IntrinsicElements[Tag],
    "class"
> &
    ElementProperties;

/** Render the nearest progress bar as a circle, turning while indeterminate. */
export function ProgressCircle(properties: ProgressCircleProperties<"svg">): JSX.Element {
    const progress = useProgress();
    const rest = omit(properties, "children");

    return renderElement(
        "svg",
        "progress-circle",
        rest,
        () => [styles.circle, progress.state() === "indeterminate" && styles.turning],
        {
            viewBox: "0 0 20 20",
            "aria-hidden": "true" as const,
            get children() {
                return contentOr(properties, () => (
                    <>
                        <ProgressCircleTrack />
                        <ProgressCircleRange />
                    </>
                ));
            },
        },
    );
}

/** Render the full ring of the nearest progress circle, under its range. */
export function ProgressCircleTrack(properties: ProgressCircleProperties<"circle">): JSX.Element {
    return renderElement("circle", "progress-circle-track", properties, styles.circleTrack, RING);
}

/** Render the share done of a progress circle as an arc, a quarter while indeterminate. */
export function ProgressCircleRange(properties: ProgressCircleProperties<"circle">): JSX.Element {
    const progress = useProgress();

    return renderElement(
        "circle",
        "progress-circle-range",
        properties,
        () => [styles.circleRange, fills.arc(progress.share() ?? TURNING_SHARE)],
        {
            ...RING,
            pathLength: "1",
            "stroke-dasharray": "1",
            "stroke-linecap": "round",
        },
    );
}

/** The properties of a progress bar's value, the native element's attributes included. */
export type ProgressValueProperties = Omit<
    JSX.HTMLAttributes<HTMLSpanElement>,
    "class" | "children"
> &
    ElementProperties & {
        /** Render the value as written, undefined while indeterminate. */
        readonly children?: (written: string | undefined, value: number | undefined) => JSX.Element;
    };

/** Render the value of the nearest progress bar as it is written, which its label reads aloud. */
export function ProgressValue(properties: ProgressValueProperties): JSX.Element {
    // write the bar's value
    const progress = useProgress();
    const rest = omit(properties, "children");

    return renderElement("span", "progress-value", rest, [text.sm, styles.value], {
        "aria-hidden": "true" as const,
        get children() {
            const { children } = properties;

            return children === undefined
                ? progress.written()
                : children(progress.written(), progress.value());
        },
    });
}

/** Read a progress bar's maximum, 100 when it sets none, refusing one at its minimum or less. */
function maximumOf(min: number, max: number | undefined): number {
    if (max !== undefined && max <= min) {
        throw new RangeError(
            `a progress bar's maximum must be above its minimum, not '${String(max)}'`,
        );
    }

    return max ?? MAXIMUM;
}
