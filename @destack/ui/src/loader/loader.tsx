import * as style from "@destack/style";
import { motion, space } from "@destack/theme/tokens.stylex";
import { type JSX, useContext } from "@destack/view";
import { OverlayContext } from "../layer/overlay.tsx";
import { Spinner } from "../spinner/index.ts";
import { loading } from "./loader.stylex.ts";

/** The loading indicator as it appears, from nothing. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The styles of the loading indicator: centered, shown only once loading takes a while. */
const styles = style.create({
    loader: {
        display: "grid",
        placeItems: "center",
        padding: space[6],
        opacity: 0,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: loading.delay,
        animationFillMode: "forwards",
    },
    waiting: {
        visibility: "hidden",
        opacity: 0,
        transitionProperty: "opacity, visibility",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        transitionDelay: loading.delay,
    },
});

/** Hide the content before once the next one takes as long as a loading indicator waits. */
export const waiting: style.Styles = styles.waiting;

/** The properties of the loading indicator. */
export interface LoaderProperties {
    /** The StyleX styles of its box, such as where it sits. */
    readonly xstyle?: style.Styles;
}

/** Render the one loading indicator, once loading takes longer than reads as instant. */
export function Loader(properties: LoaderProperties): JSX.Element {
    // hide the overlay around until the loading delay
    useContext(OverlayContext)?.wait(() => false);

    return (
        <div data-slot="loader" aria-busy="true" {...style.attrs(styles.loader, properties.xstyle)}>
            <Spinner />
        </div>
    );
}
