import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, space, stroke } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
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
    // take the height of a line of text
    text: {
        height: space[3],
        width: "60%",
        marginBlock: space[1],
    },
});

/** The properties of a skeleton, the native element's attributes included. */
export type SkeletonProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render a pulsing placeholder in the shape of content whose loading takes a while. */
export function Skeleton(properties: SkeletonProperties): JSX.Element {
    return renderElement("div", "skeleton", properties, styles.skeleton);
}

/** Render a placeholder for one line of text inside a row that already shows. */
export function SkeletonText(): JSX.Element {
    return <Skeleton aria-hidden="true" xstyle={styles.text} />;
}
