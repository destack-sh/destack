import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the spinning-top core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 21.5L4.5 11.5C4.5 9.5 7.9 8 12 8C16.1 8 19.5 9.5 19.5 11.5L12 21.5Z"/><path vector-effect="non-scaling-stroke" d="M4.5 11.5C4.5 13.5 7.9 15 12 15C16.1 15 19.5 13.5 19.5 11.5"/><path vector-effect="non-scaling-stroke" d="M12 8L12 3"/>',
} satisfies IconDrawing;

export default icon;
