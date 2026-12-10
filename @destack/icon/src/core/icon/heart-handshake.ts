import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the heart-handshake core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 20.5C6.5 16.75 3 13.5 3 9.25A4.75 4.75 0 0 1 12 6.5A4.75 4.75 0 0 1 21 9.25C21 13.5 17.5 16.75 12 20.5Z"/><path vector-effect="non-scaling-stroke" d="M12 6.5 9.25 9.25a1.75 1.75 0 0 0 2.5 2.5l2-1.75a2.25 2.25 0 0 1 3 0l2.25 2M16 15.5l-1.75-1.75M13.5 17.75l-1.75-1.75"/>',
} satisfies IconDrawing;

export default icon;
