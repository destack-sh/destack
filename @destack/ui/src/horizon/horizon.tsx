import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { dither } from "@destack/theme/dither";
import { motion } from "@destack/theme/tokens.stylex";
import { type JSX, onSettled, useEnvironment } from "@destack/view";
import { isMotionReduced } from "@destack/view/motion";
import { Backdrop, type BackdropSize, type Painter } from "../backdrop/index.ts";

/** The planet's place in a box: its middle and radius in widths, its top in heights. */
const PLANET = { middle: 0.5, radius: 1.1, top: 0.72 } as const;

/** The side of a dark pixel in CSS pixels, near the mark's fine pixels at 240 pixels. */
const PIXEL = 5;

/** How dark the surface turns across and down a box, from a light at the upper left. */
const DUSK = { across: 0.75, down: 0.7, start: 0.5 } as const;

/** How far the night moves to either side, and the milliseconds there and back. */
const SWAY = { reach: 0.16, period: 36_000 } as const;

/** The milliseconds between paints, often enough for a slow night and a pointer. */
const INTERVAL = 50;

/** The pointer's light: the lean of the night, the brightness, and the size in pixels. */
const GLOW = { lean: 0.35, strength: 0.4, radius: 130 } as const;

/** The milliseconds in which the pointer's light rises, and fades to about a third. */
const GLOW_TIME = { rise: 400, fade: 1600 } as const;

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
    // measure the pointer from the edges of the whole box
    box: {
        position: "absolute",
        inset: 0,
    },
    // cross the sky in 80 seconds, starting right of the middle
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
        animationDuration: `calc(160 * ${motion.durationLong})`,
        animationDelay: `calc(-99 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
});

/** The light of a pointer over a box, which fades once the pointer rests. */
class Glow {
    /** The distance from the left edge. */
    readonly x: number;
    /** The distance from the top edge. */
    readonly y: number;
    /** The strength at the last move, from 0 to 1. */
    readonly strength: number;
    /** The time of the last move, in milliseconds. */
    readonly time: number;

    /** Light a place at a strength and a time. */
    constructor(x: number, y: number, strength: number, time: number) {
        // store the light
        this.x = x;
        this.y = y;
        this.strength = strength;
        this.time = time;
    }

    /** Read the strength at a time. */
    at(time: number): number {
        return this.strength * Math.exp((this.time - time) / GLOW_TIME.fade);
    }

    /** Move the light to a place at a time, brighter with each move. */
    move(x: number, y: number, time: number): Glow {
        const elapsed = Math.min(time - this.time, INTERVAL);
        const strength = Math.min(1, this.at(time) + elapsed / GLOW_TIME.rise);

        return new Glow(x, y, strength, time);
    }
}

/** Paint the stars and the planet's surface under the light read at each paint. */
function surface(read: () => Glow): Painter<never> {
    return {
        name: "horizon",
        interval: INTERVAL,
        colors: {},
        paint: (context, size, time) => {
            paintStars(context, size);

            // paint a still planet for a person who prefers less motion
            if (isMotionReduced(context.canvas)) {
                paintPlanet(context, size, 0, new Glow(0, 0, 0, 0));
            }
            // follow the time and the pointer for any other
            else {
                paintPlanet(context, size, time, read());
            }
        },
    };
}

/** The properties of a horizon. */
export interface HorizonProperties {
    /** The styles a caller adds, such as its size. */
    readonly xstyle?: style.Styles;
}

/** Render the surface of the mark's planet, whose light follows the pointer, under a moon. */
export function Horizon(properties: HorizonProperties): JSX.Element {
    // follow the pointer over the page, also where a form covers the box
    const { clock } = useEnvironment();
    let box: HTMLDivElement | undefined;
    let glow = new Glow(0, 0, 0, 0);
    const follow = (event: PointerEvent) => {
        const edge = box?.getBoundingClientRect();
        if (edge !== undefined) {
            glow = glow.move(event.clientX - edge.x, event.clientY - edge.y, clock.now());
        }
    };

    // listen until the horizon leaves
    onSettled(() => {
        for (const type of ["pointerdown", "pointermove"] as const) {
            document.addEventListener(type, follow, { passive: true });
        }

        return () => {
            for (const type of ["pointerdown", "pointermove"] as const) {
                document.removeEventListener(type, follow);
            }
        };
    });
    const painter = surface(() => glow);

    return (
        <Backdrop painter={painter} xstyle={[styles.space, properties.xstyle]}>
            <div
                ref={(element) => {
                    box = element;
                }}
                aria-hidden="true"
                {...style.attrs(styles.box)}
            >
                <div data-slot="horizon-moon" {...style.attrs(styles.moon)} />
            </div>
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

/** Paint the top of the planet across a box at a time, its night side in dark pixels. */
function paintPlanet(
    context: CanvasRenderingContext2D,
    { width, height }: BackdropSize,
    time: number,
    glow: Glow,
): void {
    // fill the planet, and clip to the outline
    const top = PLANET.top * height;
    const radius = PLANET.radius * width;
    context.save();
    context.fillStyle = brand.signal;
    context.beginPath();
    context.arc(PLANET.middle * width, top + radius, radius, 0, 2 * Math.PI);
    context.fill();
    context.clip();

    // move the night with the time, and toward a pointer
    const strength = glow.at(time);
    const lean = strength * (glow.x / width - 0.5);
    const swing = Math.sin((time / SWAY.period) * 2 * Math.PI);
    const shift = DUSK.start + SWAY.reach * swing + GLOW.lean * lean;

    // outline the dark pixels
    const rows = Math.ceil((height - top) / PIXEL);
    const columns = Math.ceil(width / PIXEL);
    const area = { x: 0, y: top, width: columns * PIXEL, height: rows * PIXEL, pixel: PIXEL };
    const night = dither.draw(area, (x, y) => {
        // darken away from the light, less around the pointer
        const dusk = (DUSK.across * x) / width + (DUSK.down * (y - top)) / (height - top) - shift;
        const distance = ((x - glow.x) ** 2 + (y - glow.y) ** 2) / GLOW.radius ** 2;

        return dusk - GLOW.strength * strength * Math.exp(-distance);
    });

    // fill the night
    context.clip(new Path2D(night));
    context.fillStyle = brand.space;
    context.fillRect(0, top, width, height - top);
    context.restore();
}
