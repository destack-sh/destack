import * as style from "@destack/style";
import { color, motion, swatch } from "@destack/theme/tokens.stylex";
import { createUniqueId, type JSX, Show } from "@destack/view";

/** The globe's center and radius, in drawing units. */
const GLOBE = { x: 16, y: 16, radius: 9.6 };

/** The circle whose overlap with the globe is its shadow side. */
const SHADE = { x: 21.5, y: 18.4, radius: 10 };

/** The inclination of the ring, in degrees. */
const TILT = `rotate(-22 ${GLOBE.x} ${GLOBE.y})`;

/** An ellipse around the globe: how far down its center is, and how far it extends. */
interface Ellipse {
    /** The center's distance below the globe's center. */
    readonly drop: number;
    /** The extent to each side. */
    readonly across: number;
    /** The extent up and down. */
    readonly down: number;
}

/** The outer edge of the flat ring, lower than the inner one as its front is nearer. */
const OUTER: Ellipse = { drop: 0.3, across: 17.6, down: 5.3 };

/** The inner edge of the ring. */
const INNER: Ellipse = { drop: 0, across: 12.2, down: 3 };

/** The path of the moon, along the middle of the ring. */
const ORBIT: Ellipse = { drop: 0.15, across: 14.9, down: 4.15 };

/** The room the ring leaves on the globe in front. */
const ROOM = 0.7;

/** The radius of the moon. */
const MOON_RADIUS = 2.4;

/** The ring's band, between its edges. */
const BAND = pathOf(OUTER) + pathOf(INNER);

/** The band with its room. */
const CUT = pathOf(widen(OUTER, ROOM)) + pathOf(widen(INNER, -ROOM));

/** The turn of the moon around the globe. */
const orbit = style.keyframes({
    from: { offsetDistance: "0%" },
    to: { offsetDistance: "100%" },
});

/** The styles of the planet, in the theme's colors. */
const styles = style.create({
    planet: {
        display: "block",
        flexShrink: 0,
        overflow: "visible",
    },
    globe: {
        fill: swatch.accentSolid,
    },
    shade: {
        fill: `color-mix(in oklab, ${swatch.accentSolid} 75%, black)`,
    },
    ring: {
        fill: color.foreground,
    },
    // turn the moon at an even pace, and rest it for people who prefer less motion
    moon: {
        fill: color.foreground,
        stroke: color.background,
        animationName: { default: orbit, "@media (prefers-reduced-motion: reduce)": "none" },
        animationDuration: `calc(6 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
});

/** The properties of the planet. */
export interface PlanetProperties {
    /** Whether a moon turns around it, as while a page starts. */
    readonly isOrbited: boolean;
    /** The styles a caller adds, such as its size. */
    readonly xstyle?: style.Styles;
}

/** Render a planet in the theme's colors with a flat ring, over the words of a page's state. */
export function Planet(properties: PlanetProperties): JSX.Element {
    // tell each planet's clips apart on a page with several
    const id = createUniqueId();
    const front = `planet-front-${id}`;
    const globe = `planet-globe-${id}`;
    const room = `planet-room-${id}`;

    // draw the ring once behind the globe, and its front again over it
    const ring = () => (
        <g transform={TILT}>
            <path d={BAND} fill-rule="evenodd" {...style.attrs(styles.ring)} />
            <Show when={properties.isOrbited}>
                <circle
                    r={MOON_RADIUS}
                    {...style.attrs(styles.moon)}
                    style={{ "offset-path": `path("${pathOf(ORBIT)}")` }}
                />
            </Show>
        </g>
    );

    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            data-slot="planet"
            {...style.attrs(styles.planet, properties.xstyle)}
        >
            <defs>
                <clipPath id={front}>
                    <path d="M-8 16H40V40H-8Z" transform={TILT} />
                </clipPath>
                <clipPath id={globe}>
                    <circle cx={GLOBE.x} cy={GLOBE.y} r={GLOBE.radius} />
                </clipPath>
                <mask id={room} maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48">
                    <rect x="-8" y="-8" width="48" height="48" fill="#fff" />
                    <g clip-path={`url(#${front})`}>
                        <path d={CUT} fill="#000" fill-rule="evenodd" transform={TILT} />
                    </g>
                </mask>
            </defs>

            {/* Back of the ring, the globe cut by the room in front, then the ring's front */}
            {ring()}
            <g mask={`url(#${room})`}>
                <circle cx={GLOBE.x} cy={GLOBE.y} r={GLOBE.radius} {...style.attrs(styles.globe)} />
                <circle
                    cx={SHADE.x}
                    cy={SHADE.y}
                    r={SHADE.radius}
                    clip-path={`url(#${globe})`}
                    {...style.attrs(styles.shade)}
                />
            </g>
            <g clip-path={`url(#${front})`}>{ring()}</g>
        </svg>
    );
}

/** Write an ellipse as a path, clockwise from its start side. */
function pathOf({ drop, across, down }: Ellipse): string {
    const start = `M${GLOBE.x - across} ${GLOBE.y + drop}`;

    return `${start}a${across} ${down} 0 1 1 ${2 * across} 0a${across} ${down} 0 1 1 ${-2 * across} 0Z`;
}

/** Widen an ellipse by a distance on every side. */
function widen({ drop, across, down }: Ellipse, distance: number): Ellipse {
    return { drop, across: across + distance, down: down + distance };
}
