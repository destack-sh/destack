import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the banknote core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M4 6L20 6A1.5 1.5 0 0 1 21.5 7.5L21.5 16.5A1.5 1.5 0 0 1 20 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z"/><path vector-effect="non-scaling-stroke" d="M6.9 12A0.9 0.9 0 1 1 5.1 12A0.9 0.9 0 1 1 6.9 12ZM18.9 12A0.9 0.9 0 1 1 17.1 12A0.9 0.9 0 1 1 18.9 12Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
