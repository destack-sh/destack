import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, stroke } from "@destack/theme/tokens.stylex";
import { type JSX } from "@destack/view";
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
        animationName: pulse,
        animationDuration: `calc(4 * ${motion.durationLong})`,
        animationTimingFunction: motion.easingStandard,
        animationIterationCount: "infinite",
    },
});

/** The properties of a skeleton, the native element's attributes included. */
export type SkeletonProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render a pulsing placeholder in the shape of content that is still loading. */
export function Skeleton(properties: SkeletonProperties): JSX.Element {
    return renderElement("div", "skeleton", properties, styles.skeleton);
}
