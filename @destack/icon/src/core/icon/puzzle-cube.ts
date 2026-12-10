import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the puzzle-cube core icon. */
const icon = {
    body: '<g transform="translate(12 12) scale(.9) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 2.5l8.25 4.75v9.5L12 21.5l-8.25-4.75v-9.5ZM3.75 7.25 12 12l8.25-4.75M12 12v9.5"/><path vector-effect="non-scaling-stroke" d="M7.88 4.88L16.12 9.62"/><path vector-effect="non-scaling-stroke" d="M16.12 4.88L7.88 9.62"/><path vector-effect="non-scaling-stroke" d="M3.75 12L12 16.75"/><path vector-effect="non-scaling-stroke" d="M7.88 9.62L7.88 19.12"/><path vector-effect="non-scaling-stroke" d="M12 16.75L20.25 12"/><path vector-effect="non-scaling-stroke" d="M16.12 9.62L16.12 19.12"/></g>',
} satisfies IconDrawing;

export default icon;
