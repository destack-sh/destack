import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, Repeat } from "@destack/view";
import { loading } from "../loader/loader.stylex.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The fade a skeleton repeats while its content loads. */
const pulse = style.keyframes({
    "0%, 100%": { opacity: 1 },
    "50%": { opacity: 0.5 },
});

/** The styles of a skeleton. */
const styles = style.create({
    skeleton: {
        borderWidth: { default: null, [media.forcedColors]: stroke.border },
        borderStyle: { default: null, [media.forcedColors]: "dashed" },
        borderRadius: radius[3],
        backgroundColor: `color-mix(in oklab, ${color.foreground} 10%, transparent)`,
        // fade it in once loading takes a while, as the loading indicator
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        transitionDelay: loading.delay,
        // then pulse, and rest for people who prefer less motion
        animationName: { default: pulse, "@media (prefers-reduced-motion: reduce)": "none" },
        animationDelay: `calc(${loading.delay} + ${motion.durationShort})`,
        animationDuration: `calc(4 * ${motion.durationLong})`,
        animationTimingFunction: motion.easingStandard,
        animationIterationCount: "infinite",
    },
    // stack the lines, the last one short as a paragraph ends
    text: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        paddingBlock: space[1],
    },
    line: {
        height: space[3],
        width: { default: "100%", ":last-child": "60%" },
    },
});

/** The properties of a skeleton, the native element's attributes included. */
export type SkeletonProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render a pulsing placeholder in the shape of content whose loading takes a while. */
export function Skeleton(properties: SkeletonProperties): JSX.Element {
    return renderElement("div", "skeleton", properties, styles.skeleton);
}

/** The properties of a skeleton text. */
export interface SkeletonTextProperties {
    /** How many lines stand for the text. */
    readonly lines: number;
}

/** Render lines in place of text whose loading takes a while. */
export function SkeletonText(properties: SkeletonTextProperties): JSX.Element {
    return (
        <div data-slot="skeleton-text" aria-hidden="true" {...style.attrs(styles.text)}>
            <Repeat count={properties.lines}>{() => <Skeleton xstyle={styles.line} />}</Repeat>
        </div>
    );
}
