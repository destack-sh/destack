import * as style from "@destack/style";
import { motion, space } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { Spinner } from "../spinner/index.ts";

/** The wait before the loading indicator shows: a response within 100 ms reads as instant. */
const LOADING_DELAY = "100ms";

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
        animationDelay: LOADING_DELAY,
        animationFillMode: "forwards",
    },
});

/** The properties of the loading indicator. */
export interface LoaderProperties {
    /** The StyleX styles of its box, such as where it sits. */
    readonly xstyle?: style.Styles;
}

/** Render the one loading indicator, once loading takes longer than reads as instant. */
export function Loader(properties: LoaderProperties): JSX.Element {
    return (
        <div data-slot="loader" {...style.attrs(styles.loader, properties.xstyle)}>
            <Spinner />
        </div>
    );
}
