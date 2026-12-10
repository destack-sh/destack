import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the traffic-light core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M9 2.5H15A1.5 1.5 0 0 1 16.5 4V17A1.5 1.5 0 0 1 15 18.5H9A1.5 1.5 0 0 1 7.5 17V4A1.5 1.5 0 0 1 9 2.5Z"/><path vector-effect="non-scaling-stroke" d="M13.6 6.25a1.6 1.6 0 1 1 -3.2 0a1.6 1.6 0 1 1 3.2 0ZM13.6 10.5a1.6 1.6 0 1 1 -3.2 0a1.6 1.6 0 1 1 3.2 0ZM13.6 14.75a1.6 1.6 0 1 1 -3.2 0a1.6 1.6 0 1 1 3.2 0Z"/><path vector-effect="non-scaling-stroke" d="M7.5 5H5l2.5 3M16.5 5H19l-2.5 3M12 18.5v3"/>',
} satisfies IconDrawing;

export default icon;
