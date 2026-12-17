import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { planet, sky } from "@destack/theme/mark";
import { createUniqueId, For, type JSX, Show } from "@destack/view";

/** The ring's ellipse and inclination, shared by both halves of the ring. */
const RING = {
    cx: String(planet.centre.x),
    cy: String(planet.centre.y),
    rx: String(planet.ringReach.across),
    ry: String(planet.ringReach.down),
    transform: `rotate(${planet.ringTilt} ${planet.centre.x} ${planet.centre.y})`,
};

/** The styles of the mark: a square the size of a line of large text by default. */
const styles = style.create({
    mark: {
        display: "block",
        flexShrink: 0,
        inlineSize: `calc(${size[1]} + ${space[1]})`,
        blockSize: `calc(${size[1]} + ${space[1]})`,
    },
    // fill the space a caller draws, as an app's tile does, inside its corners
    tile: {
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: "inherit",
        overflow: "hidden",
    },
    // draw the ring in deep space on a light ground, and in cream on a dark one
    ring: {
        stroke: `light-dark(${brand.space}, ${brand.cream})`,
    },
    // draw the ring in cream on the tile's deep space
    lit: {
        stroke: brand.cream,
    },
});

/** How the mark draws: its planet alone, or on its tile of deep space and stars. */
export type MarkVariant = "planet" | "tile";

/** The properties of the mark. */
export interface MarkProperties {
    /** How the mark draws, its planet alone by default. */
    readonly variant?: MarkVariant;
    /** The styles a caller adds. */
    readonly xstyle?: style.Styles;
}

/** Render Destack's mark: its planet on the space a caller draws, or on its own tile. */
export function Mark(properties: MarkProperties): JSX.Element {
    // tell each mark's clips apart on a page with several
    const id = createUniqueId();
    const front = `mark-front-${id}`;
    const globe = `mark-globe-${id}`;
    const gap = `mark-gap-${id}`;
    const isTile = () => properties.variant === "tile";
    const ring = () => (isTile() ? styles.lit : styles.ring);
    const placed = () =>
        isTile()
            ? `translate(${sky.planet.offset} ${sky.planet.offset}) scale(${sky.planet.scale})`
            : undefined;

    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            data-slot="mark"
            {...style.attrs(styles.mark, isTile() && styles.tile, properties.xstyle)}
        >
            <defs>
                <clipPath id={front}>
                    <path d="M-8 16H40V40H-8Z" transform={RING.transform} />
                </clipPath>
                <clipPath id={globe}>
                    <circle cx={planet.centre.x} cy={planet.centre.y} r={planet.radius} />
                </clipPath>
                <mask id={gap} maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48">
                    <rect x="-8" y="-8" width="48" height="48" fill="#fff" />
                    <g clip-path={`url(#${front})`}>
                        <ellipse
                            {...RING}
                            fill="none"
                            stroke="#000"
                            stroke-width={String(planet.ringGap)}
                        />
                    </g>
                </mask>
            </defs>

            {/* Tile: deep space and its stars */}
            <Show when={isTile()}>
                <rect width="32" height="32" fill={brand.space} />
                <For each={sky.stars}>
                    {(star) => (
                        <circle
                            cx={star.x}
                            cy={star.y}
                            r={star.radius}
                            fill={brand.cream}
                            opacity={star.opacity}
                        />
                    )}
                </For>
            </Show>

            {/* Planet: the back of the ring, the globe cut by the gap in front, then the ring's front */}
            <g transform={placed()}>
                <ellipse
                    {...RING}
                    fill="none"
                    stroke-width={String(planet.ringBand)}
                    {...style.attrs(ring())}
                />
                <g mask={`url(#${gap})`}>
                    <circle
                        cx={planet.centre.x}
                        cy={planet.centre.y}
                        r={planet.radius}
                        fill={brand.signal}
                    />
                    <circle
                        cx={planet.shadow.x}
                        cy={planet.shadow.y}
                        r={planet.shadow.radius}
                        fill={brand.shadow}
                        clip-path={`url(#${globe})`}
                    />
                </g>

                <g clip-path={`url(#${front})`}>
                    <ellipse
                        {...RING}
                        fill="none"
                        stroke-width={String(planet.ringBand)}
                        {...style.attrs(ring())}
                    />
                </g>
            </g>
        </svg>
    );
}
