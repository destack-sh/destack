import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the weather app icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M6.75 20.5a3.75 3.75 0 0 1-.6-7.45 5.25 5.25 0 0 1 10.1-1.4 3.5 3.5 0 0 1 .5 8.85ZM16 4L16 2.5M18.83 5.17L19.89 4.11M20 8L21.5 8M18.83 10.83L19.89 11.89M13.17 5.17L12.11 4.11"/><path vector-effect="non-scaling-stroke" d="M18.5 8a2.5 2.5 0 1 1 -5 0a2.5 2.5 0 1 1 5 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
