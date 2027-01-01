import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { dither } from "@destack/theme/dither";
import { motion } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { Backdrop, type BackdropSize, type Painter } from "../backdrop/index.ts";

/** The planet's place in a box: its middle and radius in widths, its top in heights. */
const PLANET = { middle: 0.5, radius: 1.1, top: 0.72 } as const;

/** The side of a dark pixel in CSS pixels, near the mark's fine pixels at 240 pixels. */
const PIXEL = 5;

/** How dark the surface turns across and down a box, from a light at the upper left. */
const DUSK = { across: 0.75, down: 0.7, start: 0.5 } as const;

/** The area for each star in square CSS pixels, about 90 stars on a phone's screen. */
const STAR_AREA = 3600;

/** The fractions that spread points evenly in two dimensions, Roberts' R2 sequence. */
const STAR_STEP = { across: 0.754_877_666, down: 0.569_840_291 } as const;

/** The golden ratio's fraction, which spreads the stars' light. */
const LIGHT_STEP = 0.618_034;

/** The width of the moon, less in a low or narrow box. */
const MOON = "min(4.2cqi, 3.6cqb)";

/** The moon's path over the planet, from past one side of a box to past the other. */
const orbit = style.keyframes({
    from: { rotate: "-24deg" },
    to: { rotate: "28deg" },
});

/** The styles of a horizon: deep space, and the moon on an arm from the planet's middle. */
const styles = style.create({
    space: {
        containerType: "size",
        overflow: "hidden",
        backgroundColor: brand.space,
    },
    // cross the sky in four minutes, starting right of the middle
    moon: {
        position: "absolute",
        left: `${PLANET.middle * 100}cqi`,
        top: `calc(${PLANET.top * 100}cqb + ${PLANET.radius * 100}cqi)`,
        inlineSize: MOON,
        blockSize: MOON,
        marginBlockStart: `calc(${MOON} / -2)`,
        marginInlineStart: `calc(${MOON} / -2)`,
        borderRadius: "50%",
        backgroundColor: brand.cream,
        rotate: "8deg",
        transform: `translateY(calc(${PLANET.radius * -100}cqi - 6cqb))`,
        animationName: { default: orbit, [media.motionReduce]: "none" },
        animationDuration: `calc(480 * ${motion.durationLong})`,
        animationDelay: `calc(-296 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
});

/** The painter of the stars and the planet's surface. */
const SURFACE: Painter<never> = {
    name: "horizon",
    interval: null,
    colors: {},
    paint: (context, size) => {
        paintStars(context, size);
        paintPlanet(context, size);
    },
};

/** The properties of a horizon. */
export interface HorizonProperties {
    /** The styles a caller adds, such as its size. */
    readonly xstyle?: style.Styles;
}

/** Render the surface of the mark's planet from close by, its moon crossing the space above. */
export function Horizon(properties: HorizonProperties): JSX.Element {
    return (
        <Backdrop painter={SURFACE} xstyle={[styles.space, properties.xstyle]}>
            <div aria-hidden="true" data-slot="horizon-moon" {...style.attrs(styles.moon)} />
        </Backdrop>
    );
}

/** Paint stars spread evenly over a box, each with a size and a light. */
function paintStars(context: CanvasRenderingContext2D, { width, height }: BackdropSize): void {
    // count the stars of the box
    context.fillStyle = brand.cream;
    const count = Math.round((width * height) / STAR_AREA);
    for (let index = 1; index <= count; index += 1) {
        // place the star, a few larger and brighter than the rest
        const x = ((index * STAR_STEP.across) % 1) * width;
        const y = ((index * STAR_STEP.down) % 1) * height;
        const light = ((index * LIGHT_STEP) % 1) ** 4;

        // draw the star
        context.globalAlpha = 0.25 + 0.65 * light;
        context.beginPath();
        context.arc(x, y, (1 + 1.5 * light) / 2, 0, 2 * Math.PI);
        context.fill();
    }
    context.globalAlpha = 1;
}

/** Paint the top of the planet across a box, its night side in dark pixels. */
function paintPlanet(context: CanvasRenderingContext2D, { width, height }: BackdropSize): void {
    // fill the planet, and clip to the outline
    const top = PLANET.top * height;
    const radius = PLANET.radius * width;
    context.save();
    context.fillStyle = brand.signal;
    context.beginPath();
    context.arc(PLANET.middle * width, top + radius, radius, 0, 2 * Math.PI);
    context.fill();
    context.clip();

    // darken away from the light
    const rows = Math.ceil((height - top) / PIXEL);
    const columns = Math.ceil(width / PIXEL);
    const area = { x: 0, y: top, width: columns * PIXEL, height: rows * PIXEL, pixel: PIXEL };
    const night = dither.draw(
        area,
        (x, y) => (DUSK.across * x) / width + (DUSK.down * (y - top)) / (height - top) - DUSK.start,
    );

    // fill the night
    context.clip(new Path2D(night));
    context.fillStyle = brand.space;
    context.fillRect(0, top, width, height - top);
    context.restore();
}
