import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the crosshair core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M19.5 12A7.5 7.5 0 1 1 4.5 12A7.5 7.5 0 1 1 19.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 7.5"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21.5"/><path vector-effect="non-scaling-stroke" d="M2.5 12L7.5 12"/><path vector-effect="non-scaling-stroke" d="M16.5 12L21.5 12"/><path vector-effect="non-scaling-stroke" d="M13 12A1 1 0 1 1 11 12A1 1 0 1 1 13 12Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
