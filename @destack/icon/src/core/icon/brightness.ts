import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the brightness core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M16 12a4 4 0 1 1 -8 0a4 4 0 1 1 8 0Z"/><path vector-effect="non-scaling-stroke" d="M12 8a4 4 0 0 1 0 8Z" fill="currentColor" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18.75 12L20.5 12M16.77 16.77L18.01 18.01M12 18.75L12 20.5M7.23 16.77L5.99 18.01M5.25 12L3.5 12M7.23 7.23L5.99 5.99M12 5.25L12 3.5M16.77 7.23L18.01 5.99"/>',
} satisfies IconDrawing;

export default icon;
