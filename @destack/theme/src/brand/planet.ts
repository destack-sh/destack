import { dither } from "./dither.ts";

/** The size the planet shows at, which picks its drawing. */
export type PlanetSize = "large" | "medium" | "small" | "tiny";

/** Where the planet stands: alone, or in the middle of a tile. */
export type PlanetPlace = "alone" | "tile";

/** What the planet tells: all is well, nothing is there, no way in, or something broke. */
export type PlanetState = "whole" | "absent" | "forbidden" | "broken";

/** The red of a planet that is forbidden. */
const FORBIDDEN = "#d8343a";

/** The slices of a broken planet from top to bottom: where each starts and ends, and its shift. */
const SLICES = [
    { top: -8, bottom: 11.4, shift: 0 },
    { top: 11.6, bottom: 14.9, shift: 2.6 },
    { top: 15.1, bottom: 19.4, shift: -1.8 },
    { top: 19.6, bottom: 40, shift: 1 },
] as const;

/** The scale of the planet on a tile at each size. */
const SCALES: Readonly<Record<PlanetSize, number>> = {
    large: 0.943,
    medium: 0.943,
    small: 0.943,
    tiny: 1.019,
};

/** How the globe darkens past the light at the sizes with pixels. */
const DUSKS = {
    /** Fine pixels, which turn dark up to the edge. */
    large: { grid: dither.grid.fine, start: -1.7, width: 5.4, darkest: 1, rim: 0 },
    /** Larger pixels, at most every other one dark, inside an edge that stays whole. */
    medium: { grid: dither.grid.medium, start: -3, width: 7, darkest: 0.5, rim: 0.6 },
} as const;

/** The tone below which a pixel at the globe's edge stays light, as it would only notch it. */
const NOTCH = 0.45;

/** An ellipse around the globe's centre: how far it extends to each side, and up and down. */
interface Ellipse {
    /** The extent to each side. */
    readonly across: number;
    /** The extent up and down. */
    readonly down: number;
}

/** The colors and ids of one drawing of the planet. */
export interface PlanetDrawing {
    /**
     * The size it shows at.
     *
     * Its pixels are fine from 128 pixels and larger from 64.
     * It has a plain night side below, and a bolder ring at 16.
     */
    readonly size: PlanetSize;
    /** Where it stands. */
    readonly place: PlanetPlace;
    /** What it tells. */
    readonly state: PlanetState;
    /** The ring's color. */
    readonly ring: string;
    /** The globe's color. */
    readonly globe: string;
    /** The color of the globe's night side, null for the ground that shows through. */
    readonly night: string | null;
    /** What tells its clips apart on a page with several. */
    readonly id: string;
}

/** The mark's planet in its drawing units, 32 to a side, lit from ten o'clock. */
export const planet = {
    /** The globe's centre. */
    centre: { x: 16, y: 16 },
    /** The globe's radius. */
    radius: 9.5,
    /** The circle that the light covers, past which the night begins. */
    light: { x: 13.04, y: 14.29, radius: 9.69 },
    /** The outer edge of the flat ring. */
    outer: { across: 15.2, down: 4.27 },
    /** The inner edge of the flat ring. */
    inner: { across: 11.59, down: 2.28 },
    /** The ring's inclination, in degrees. */
    tilt: -22,
    /** The room between the ring and the globe in front. */
    room: 0.71,
    /** The path of a moon, along the middle of the ring. */
    orbit: "M3.58 21.02a13.39 3.27 -22 1 1 24.84 -10.04a13.39 3.27 -22 1 1 -24.84 10.04Z",
    /** The radius of the moon. */
    moon: 2.2,

    /** Draw the planet as SVG markup, everything around it left clear. */
    draw({ size, place, state, ring, globe, night, id }: PlanetDrawing): string {
        // widen the ring and its room at the size of a browser tab
        const isTiny = size === "tiny";
        const outer = isTiny ? { across: planet.outer.across, down: 4.75 } : planet.outer;
        const inner = isTiny ? { across: 11.4, down: 1.9 } : planet.inner;
        const room = isTiny ? 1.19 : planet.room;

        // outline the globe, the light and the ring
        const { centre, light, radius } = planet;
        const tilt = `transform="rotate(${planet.tilt} ${centre.x} ${centre.y})"`;
        const disc = circle(centre.x, centre.y, radius);
        const band = ellipse(outer) + ellipse(inner);
        const cut = ellipse(widen(outer, room)) + ellipse(widen(inner, -room));

        // shade it with pixels, or with a plain night side where they would be too small to see
        const dark = `M0 0H32V32H0Z${circle(light.x, light.y, light.radius)}`;
        const scale = place === "tile" ? SCALES[size] : 1;
        const isDithered = size === "large" || size === "medium";
        const pixels = isDithered ? dusk(size, scale) : "";
        const holes = night === null ? `<path d="${pixels}" fill="#000"/>` : "";
        const shade =
            night === null
                ? ""
                : isDithered
                  ? `<path d="${pixels}" fill="${night}" clip-path="url(#globe-${id})"/>`
                  : `<path d="${dark}" fill="${night}" fill-rule="evenodd" clip-path="url(#globe-${id})"/>`;

        // shrink it toward the middle of its tile
        const middle = round(centre.x * (1 - scale));

        // draw the globe within its ring, or the ring alone
        const color = state === "forbidden" ? FORBIDDEN : globe;
        const whole =
            state === "absent"
                ? `<path d="${band}" fill="${ring}" fill-rule="evenodd" ${tilt}/>`
                : [
                      `<g mask="url(#behind-${id})"><path d="${band}" fill="${ring}" fill-rule="evenodd" ${tilt}/></g>`,
                      `<g mask="url(#lit-${id})"><path d="${disc}" fill="${color}"/>${shade}</g>`,
                      `<g clip-path="url(#front-${id})"><path d="${band}" fill="${ring}" fill-rule="evenodd" ${tilt}/></g>`,
                  ].join("");

        return [
            `<g transform="translate(${middle} ${middle}) scale(${scale})">`,
            "<defs>",
            `<clipPath id="front-${id}"><path d="M-8 16H40V40H-8Z" ${tilt}/></clipPath>`,
            `<clipPath id="globe-${id}"><path d="${disc}"/></clipPath>`,
            `<mask id="behind-${id}" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48"><path d="M-8 -8H40V40H-8Z" fill="#fff"/><path d="${circle(centre.x, centre.y, radius + room * 0.8)}" fill="#000"/></mask>`,
            `<mask id="lit-${id}" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48"><path d="M-8 -8H40V40H-8Z" fill="#fff"/><g clip-path="url(#front-${id})"><path d="${cut}" fill="#000" fill-rule="evenodd" ${tilt}/></g>${holes}</mask>`,
            "</defs>",
            state === "broken" ? slice(whole, id) : whole,
            "</g>",
        ].join("");
    },
} as const;

/** Cut a drawing into slices, each shifted to a side. */
function slice(drawing: string, id: string): string {
    const slices = SLICES.map(
        ({ top, bottom, shift }, index) =>
            `<clipPath id="slice-${index}-${id}"><path d="M-8 ${top}H40V${bottom}H-8Z"/></clipPath><g transform="translate(${shift} 0)"><g clip-path="url(#slice-${index}-${id})"><use href="#whole-${id}"/></g></g>`,
    );

    return `<defs><g id="whole-${id}">${drawing}</g></defs>${slices.join("")}`;
}

/** Outline the dark pixels of the globe at a scale, on a grid that starts at its middle. */
function dusk(size: keyof typeof DUSKS, scale: number): string {
    // cover the globe with whole periods on each side of its middle
    const { centre, light, radius } = planet;
    const { grid, start, width, darkest, rim } = DUSKS[size];
    const pixel = 32 / grid / scale;
    const reach = Math.ceil(radius / pixel / dither.period) * dither.period * pixel;
    const area = { x: centre.x - reach, y: centre.y - reach, width: 2 * reach, height: 2 * reach };

    return dither.draw({ ...area, pixel }, (x, y) => {
        // darken away from the light
        const past = Math.hypot(x - light.x, y - light.y) - light.radius;
        const tone = (past - start) / width;

        // leave the edge whole, or at least while it is light
        const depth = radius - Math.hypot(x - centre.x, y - centre.y);
        const isWhole = depth < rim * pixel || (depth < pixel && tone < NOTCH);

        return isWhole ? 0 : Math.min(tone, darkest);
    });
}

/** Round a length to the thousandth, which no screen shows. */
function round(length: number): number {
    return Math.round(length * 1000) / 1000;
}

/** Write a circle as a path. */
function circle(x: number, y: number, radius: number): string {
    return `M${x - radius} ${y}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0Z`;
}

/** Write an ellipse around the globe's centre as a path. */
function ellipse({ across, down }: Ellipse): string {
    return `M${16 - across} 16a${across} ${down} 0 1 0 ${2 * across} 0a${across} ${down} 0 1 0 ${-2 * across} 0Z`;
}

/** Widen an ellipse by a distance on every side. */
function widen({ across, down }: Ellipse, distance: number): Ellipse {
    return { across: across + distance, down: down + distance };
}
