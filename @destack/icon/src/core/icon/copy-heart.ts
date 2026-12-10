import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the copy-heart core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M10.5 9H19.5A1.5 1.5 0 0 1 21 10.5V19.5A1.5 1.5 0 0 1 19.5 21H10.5A1.5 1.5 0 0 1 9 19.5V10.5A1.5 1.5 0 0 1 10.5 9Z"/><path vector-effect="non-scaling-stroke" d="M15 9V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h5"/><g transform="translate(15 15) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
