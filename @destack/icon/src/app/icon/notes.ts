import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the notes app icon. */
const icon = {
    body: '<g transform="rotate(-4 12 12)"><path vector-effect="non-scaling-stroke" d="M5.5 5.5H18.5A1.5 1.5 0 0 1 20 7V19.5A1.5 1.5 0 0 1 18.5 21H5.5A1.5 1.5 0 0 1 4 19.5V7A1.5 1.5 0 0 1 5.5 5.5ZM7.5 3.5v4M10.5 3.5v4M13.5 3.5v4M16.5 3.5v4M7 12h10M7 15h10M7 18h6"/><path vector-effect="non-scaling-stroke" d="M4 5.5h16V8H4Z" fill="currentColor" stroke="none"/></g>',
} satisfies IconDrawing;

export default icon;
