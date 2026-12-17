import { brand } from "./brand.stylex.ts";

/** The mark's planet in its drawing units, shared by the mark and every drawing of the planet. */
export const planet = {
    /** The globe's centre. */
    centre: { x: 16, y: 16 },
    /** The globe's radius. */
    radius: 11,
    /** The ring's reach across and down from the centre. */
    ringReach: { across: 15.2, down: 4.2 },
    /** The ring's inclination, in degrees. */
    ringTilt: -22,
    /** The ring's band width. */
    ringBand: 2.6,
    /** The width of the gap the ring cuts through the globe in front, band included. */
    ringGap: 5.8,
    /** The circle whose overlap with the globe is the globe's shadow side. */
    shadow: { x: 20.62, y: 20.62, radius: 11.22 },
} as const;

/** The sky around the planet on the mark's tile, in its drawing units. */
export const sky = {
    /** How the planet sits on the tile: offset, then scale, leaving the stars room. */
    planet: { offset: 2.24, scale: 0.86 },
    /** The stars around the planet, each its place, radius and opacity. */
    stars: [
        { x: 16, y: 1.6, radius: 0.5, opacity: 0.85 },
        { x: 23.1, y: 3.7, radius: 0.26, opacity: 0.4 },
        { x: 29.56, y: 8.17, radius: 0.32, opacity: 0.55 },
        { x: 29.85, y: 16, radius: 0.28, opacity: 0.45 },
        { x: 28.02, y: 22.94, radius: 0.24, opacity: 0.35 },
        { x: 23.99, y: 29.84, radius: 0.34, opacity: 0.6 },
        { x: 16, y: 29.75, radius: 0.27, opacity: 0.42 },
        { x: 7.77, y: 30.26, radius: 0.4, opacity: 0.7 },
        { x: 3.84, y: 23.02, radius: 0.25, opacity: 0.38 },
        { x: 2, y: 16, radius: 0.3, opacity: 0.5 },
        { x: 4.12, y: 9.14, radius: 0.23, opacity: 0.34 },
        { x: 8.09, y: 2.3, radius: 0.33, opacity: 0.55 },
    ],
} as const;

/** The ring's ellipse attributes, its inclination as a transform. */
const RING = `cx="${planet.centre.x}" cy="${planet.centre.y}" rx="${planet.ringReach.across}" ry="${planet.ringReach.down}" transform="rotate(${planet.ringTilt} ${planet.centre.x} ${planet.centre.y})"`;

/** Destack's mark as SVG markup, as the brand draws it. */
export const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <clipPath id="front"><path d="M-8 16H40V40H-8Z" transform="rotate(${planet.ringTilt} ${planet.centre.x} ${planet.centre.y})"/></clipPath>
    <clipPath id="globe"><circle cx="${planet.centre.x}" cy="${planet.centre.y}" r="${planet.radius}"/></clipPath>
    <mask id="gap" maskUnits="userSpaceOnUse" x="-8" y="-8" width="48" height="48">
      <rect x="-8" y="-8" width="48" height="48" fill="#fff"/>
      <g clip-path="url(#front)"><ellipse ${RING} fill="none" stroke="#000" stroke-width="${planet.ringGap}"/></g>
    </mask>
  </defs>
  <rect width="32" height="32" rx="7" fill="${brand.space}"/>
  <g transform="translate(1.6 1.6) scale(0.9)">
    <ellipse ${RING} fill="none" stroke="${brand.cream}" stroke-width="${planet.ringBand}"/>
    <g mask="url(#gap)">
      <circle cx="${planet.centre.x}" cy="${planet.centre.y}" r="${planet.radius}" fill="${brand.signal}"/>
      <circle cx="${planet.shadow.x}" cy="${planet.shadow.y}" r="${planet.shadow.radius}" fill="${brand.shadow}" clip-path="url(#globe)"/>
    </g>
    <g clip-path="url(#front)"><ellipse ${RING} fill="none" stroke="${brand.cream}" stroke-width="${planet.ringBand}"/></g>
  </g>
</svg>`;
