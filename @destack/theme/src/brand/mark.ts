import { brand } from "./brand.stylex.ts";

/** The size a mark shows at, which picks its drawing. */
export type MarkSize = "large" | "small" | "tiny";

/** An ellipse around the globe's centre: how far it extends to each side, and up and down. */
interface Ellipse {
    /** The extent to each side. */
    readonly across: number;
    /** The extent up and down. */
    readonly down: number;
}

/** The colors and ids of one drawing of the planet. */
export interface PlanetDrawing {
    /** The size it shows at: dots from 80 pixels, a plain night side below, a bolder ring at 16. */
    readonly size: MarkSize;
    /** The ring's color. */
    readonly ring: string;
    /** The globe's color. */
    readonly globe: string;
    /** The color of the globe's night side, below the size of dots. */
    readonly night: string;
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
    /** The dots that melt into the night on the globe's far side. */
    dots: "M21.56 8.17a0.89 0.89 0 1 0 1.78 0a0.89 0.89 0 1 0 -1.78 0ZM22.58 9.32a1.02 1.02 0 1 0 2.05 0a1.02 1.02 0 1 0 -2.05 0ZM21.87 10.47a0.58 0.58 0 1 0 1.17 0a0.58 0.58 0 1 0 -1.17 0ZM23.54 10.47a1.21 1.21 0 1 0 2.43 0a1.21 1.21 0 1 0 -2.43 0ZM22.8 11.63a0.8 0.8 0 1 0 1.6 0a0.8 0.8 0 1 0 -1.6 0ZM22.04 12.78a0.41 0.41 0 1 0 0.81 0a0.41 0.41 0 1 0 -0.81 0ZM11.88 23.14a0.21 0.21 0 1 0 0.42 0a0.21 0.21 0 1 0 -0.42 0ZM10.34 24.29a0.59 0.59 0 1 0 1.19 0a0.59 0.59 0 1 0 -1.19 0ZM23.68 12.78a1.07 1.07 0 1 0 2.14 0a1.07 1.07 0 1 0 -2.14 0ZM22.89 13.93a0.71 0.71 0 1 0 1.42 0a0.71 0.71 0 1 0 -1.42 0ZM22.06 15.08a0.38 0.38 0 1 0 0.77 0a0.38 0.38 0 1 0 -0.77 0ZM14.16 23.14a0.23 0.23 0 1 0 0.46 0a0.23 0.23 0 1 0 -0.46 0ZM12.7 24.29a0.54 0.54 0 1 0 1.07 0a0.54 0.54 0 1 0 -1.07 0ZM11.21 25.44a0.88 0.88 0 1 0 1.76 0a0.88 0.88 0 1 0 -1.76 0ZM24.66 13.93a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM23.7 15.08a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0ZM22.84 16.23a0.76 0.76 0 1 0 1.52 0a0.76 0.76 0 1 0 -1.52 0ZM21.93 17.38a0.52 0.52 0 1 0 1.04 0a0.52 0.52 0 1 0 -1.04 0ZM20.96 18.53a0.34 0.34 0 1 0 0.68 0a0.34 0.34 0 1 0 -0.68 0ZM19.91 19.68a0.23 0.23 0 1 0 0.47 0a0.23 0.23 0 1 0 -0.47 0ZM18.78 20.84a0.21 0.21 0 1 0 0.42 0a0.21 0.21 0 1 0 -0.42 0ZM17.57 21.99a0.28 0.28 0 1 0 0.55 0a0.28 0.28 0 1 0 -0.55 0ZM16.27 23.14a0.42 0.42 0 1 0 0.84 0a0.42 0.42 0 1 0 -0.84 0ZM14.91 24.29a0.63 0.63 0 1 0 1.26 0a0.63 0.63 0 1 0 -1.26 0ZM13.49 25.44a0.9 0.9 0 1 0 1.79 0a0.9 0.9 0 1 0 -1.79 0ZM24.66 16.23a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM23.59 17.38a1.16 1.16 0 1 0 2.33 0a1.16 1.16 0 1 0 -2.33 0ZM22.65 18.53a0.95 0.95 0 1 0 1.9 0a0.95 0.95 0 1 0 -1.9 0ZM21.65 19.68a0.8 0.8 0 1 0 1.59 0a0.8 0.8 0 1 0 -1.59 0ZM20.59 20.84a0.7 0.7 0 1 0 1.41 0a0.7 0.7 0 1 0 -1.41 0ZM19.46 21.99a0.69 0.69 0 1 0 1.37 0a0.69 0.69 0 1 0 -1.37 0ZM18.25 23.14a0.74 0.74 0 1 0 1.48 0a0.74 0.74 0 1 0 -1.48 0ZM16.98 24.29a0.86 0.86 0 1 0 1.72 0a0.86 0.86 0 1 0 -1.72 0ZM15.65 25.44a1.05 1.05 0 1 0 2.09 0a1.05 1.05 0 1 0 -2.09 0ZM14.3 26.59a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM24.66 18.53a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM23.51 19.68a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM22.36 20.84a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM21.27 21.99a1.18 1.18 0 1 0 2.35 0a1.18 1.18 0 1 0 -2.35 0ZM20.14 23.14a1.16 1.16 0 1 0 2.32 0a1.16 1.16 0 1 0 -2.32 0ZM18.94 24.29a1.21 1.21 0 1 0 2.41 0a1.21 1.21 0 1 0 -2.41 0ZM17.76 25.44a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM23.51 21.99a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM22.36 23.14a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM21.21 24.29a1.24 1.24 0 1 0 2.47 0a1.24 1.24 0 1 0 -2.47 0ZM22.81 10.05a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM24.31 11.71a0.12 0.12 0 1 0 0.25 0a0.12 0.12 0 1 0 -0.25 0ZM23.14 19.4a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM23.12 19.53a0.23 0.23 0 1 0 0.47 0a0.23 0.23 0 1 0 -0.47 0ZM21.94 20.9a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM20.77 22.07a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM16.06 24.55a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM15.75 24.86a0.06 0.06 0 1 0 0.12 0a0.06 0.06 0 1 0 -0.12 0ZM17.59 25.23a0.16 0.16 0 1 0 0.31 0a0.16 0.16 0 1 0 -0.31 0Z",

    /** Draw the planet as SVG markup, everything around it left clear. */
    draw({ size, ring, globe, night, id }: PlanetDrawing): string {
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

        // shade it with dots, or with a plain night side where dots would be too small to see
        const dark = `M0 0H32V32H0Z${circle(light.x, light.y, light.radius)}`;
        const dots = size === "large" ? `<path d="${planet.dots}" fill="#000"/>` : "";
        const shade =
            size === "large"
                ? ""
                : `<path d="${dark}" fill="${night}" fill-rule="evenodd" clip-path="url(#globe-${id})"/>`;

        return `<defs>
    <clipPath id="front-${id}"><path d="M-8 16H40V40H-8Z" ${tilt}/></clipPath>
    <clipPath id="globe-${id}"><path d="${disc}"/></clipPath>
    <mask id="behind-${id}" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48"><path d="M-8 -8H40V40H-8Z" fill="#fff"/><path d="${circle(centre.x, centre.y, radius + room * 0.8)}" fill="#000"/></mask>
    <mask id="lit-${id}" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48"><path d="M-8 -8H40V40H-8Z" fill="#fff"/><g clip-path="url(#front-${id})"><path d="${cut}" fill="#000" fill-rule="evenodd" ${tilt}/></g>${dots}</mask>
  </defs>
  <g mask="url(#behind-${id})"><path d="${band}" fill="${ring}" fill-rule="evenodd" ${tilt}/></g>
  <g mask="url(#lit-${id})"><path d="${disc}" fill="${globe}"/>${shade}</g>
  <g clip-path="url(#front-${id})"><path d="${band}" fill="${ring}" fill-rule="evenodd" ${tilt}/></g>`;
    },
} as const;

/** How the planet sits on a tile at each size, as the transform of its group. */
export const placement: Readonly<Record<MarkSize, string>> = {
    large: "translate(0.91 0.91) scale(0.943)",
    small: "translate(0.91 0.91) scale(0.943)",
    tiny: "translate(-0.3 -0.3) scale(1.019)",
};

/** Destack's mark as SVG markup, the planet on its tile of deep space. */
export const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="${brand.space}"/>
  <g transform="${placement.large}">${planet.draw({ size: "large", ring: brand.cream, globe: brand.signal, night: brand.shadow, id: "mark" })}</g>
</svg>`;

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
