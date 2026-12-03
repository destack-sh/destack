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
