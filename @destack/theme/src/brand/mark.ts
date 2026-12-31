import { brand } from "./brand.stylex.ts";
import { planet } from "./planet.ts";

/** Destack's mark as SVG markup, the planet on its tile of deep space. */
export const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="${brand.space}"/>
  ${planet.draw({ size: "medium", place: "tile", state: "whole", ring: brand.cream, globe: brand.signal, night: null, id: "mark" })}
</svg>`;
