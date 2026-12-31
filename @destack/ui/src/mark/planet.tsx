import * as style from "@destack/style";
import { brand } from "@destack/theme/brand.stylex";
import { planet, type PlanetState } from "@destack/theme/planet";
import { color, motion } from "@destack/theme/tokens.stylex";
import { createUniqueId, type JSX, Show } from "@destack/view";

/** The turn of the moon around the globe. */
const orbit = style.keyframes({
    from: { offsetDistance: "0%" },
    to: { offsetDistance: "100%" },
});

/** The styles of the planet, its ring in the text's color. */
const styles = style.create({
    planet: {
        display: "block",
        flexShrink: 0,
        overflow: "visible",
        color: color.foreground,
    },
    // turn the moon at an even pace, and rest it for people who prefer less motion
    moon: {
        fill: "currentColor",
        stroke: color.background,
        animationName: { default: orbit, "@media (prefers-reduced-motion: reduce)": "none" },
        animationDuration: `calc(6 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
});

/** The properties of the planet. */
export interface PlanetProperties {
    /** What the planet tells. */
    readonly state: PlanetState;
    /** Whether a moon turns around it, as while a page starts. */
    readonly isOrbited: boolean;
    /** The styles a caller adds, such as its size. */
    readonly xstyle?: style.Styles;
}

/** Render the mark's planet large, over the words of a page's state. */
export function Planet(properties: PlanetProperties): JSX.Element {
    // tell each planet's clips apart on a page with several
    const id = createUniqueId();
    const drawing = planet.draw({
        size: "medium",
        place: "alone",
        state: properties.state,
        ring: "currentColor",
        globe: brand.signal,
        night: brand.space,
        id,
    });

    // draw the moon behind the globe, and again before it on its way around the front
    const moon = () => (
        <Show when={properties.isOrbited}>
            <circle
                r={planet.moon}
                {...style.attrs(styles.moon)}
                style={{ "offset-path": `path("${planet.orbit}")` }}
            />
        </Show>
    );

    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            data-slot="planet"
            {...style.attrs(styles.planet, properties.xstyle)}
        >
            <g innerHTML={drawing} />
            <g mask={`url(#behind-${id})`}>{moon()}</g>
            <g clip-path={`url(#front-${id})`}>{moon()}</g>
        </svg>
    );
}
