import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the vignette core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M4 4.5H20A1.5 1.5 0 0 1 21.5 6V18A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V6A1.5 1.5 0 0 1 4 4.5Z"/><path vector-effect="non-scaling-stroke" d="M18.5 12A6.5 5 0 1 1 5.5 12A6.5 5 0 1 1 18.5 12Z"/><path vector-effect="non-scaling-stroke" d="M2.5 4.5h5l-5 4ZM21.5 4.5h-5l5 4ZM2.5 19.5h5l-5-4ZM21.5 19.5h-5l5-4Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
