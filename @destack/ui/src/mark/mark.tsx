import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { planet } from "@destack/theme/mark";
import { createUniqueId, type JSX } from "@destack/view";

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
    // draw the ring in deep space on a light ground, and in cream on a dark one
    ring: {
        stroke: `light-dark(${brand.space}, ${brand.cream})`,
    },
});

/** Render Destack's mark, its planet without the tile, on the space a caller draws. */
export function Mark(properties: { readonly xstyle?: style.Styles }): JSX.Element {
    // tell each mark's clips apart on a page with several
    const id = createUniqueId();
    const front = `mark-front-${id}`;
    const globe = `mark-globe-${id}`;
    const gap = `mark-gap-${id}`;

    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            data-slot="mark"
            {...style.attrs(styles.mark, properties.xstyle)}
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

            {/* draw the back of the ring, then the globe with its shadow side, cut by the gap in front */}
            <ellipse
                {...RING}
                fill="none"
                stroke-width={String(planet.ringBand)}
                {...style.attrs(styles.ring)}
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

            {/* close the ring in front of the globe */}
            <g clip-path={`url(#${front})`}>
                <ellipse
                    {...RING}
                    fill="none"
                    stroke-width={String(planet.ringBand)}
                    {...style.attrs(styles.ring)}
                />
            </g>
        </svg>
    );
}
