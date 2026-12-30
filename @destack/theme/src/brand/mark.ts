import { brand } from "./brand.stylex.ts";
import { planet, type PlanetSize } from "./planet.ts";

/** How the planet sits on a tile at each size, as the transform of its group. */
export const placement: Readonly<Record<PlanetSize, string>> = {
    large: "translate(0.91 0.91) scale(0.943)",
    small: "translate(0.91 0.91) scale(0.943)",
    tiny: "translate(-0.3 -0.3) scale(1.019)",
};

/** Destack's mark as SVG markup, the planet on its tile of deep space. */
export const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="${brand.space}"/>
  <g transform="${placement.large}">${planet.draw({ size: "large", ring: brand.cream, globe: brand.signal, night: null, id: "mark" })}</g>
</svg>`;
