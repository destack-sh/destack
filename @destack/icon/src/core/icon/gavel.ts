import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the gavel core icon. */
const icon = {
    body: '<g transform="translate(12 11) rotate(45) scale(.85) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7.5 3.5h9a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z"/><path vector-effect="non-scaling-stroke" d="M9.5 3.5v6M14.5 3.5v6"/><path vector-effect="non-scaling-stroke" d="M12 9.5v11"/></g><path vector-effect="non-scaling-stroke" d="M13 20.5h8"/>',
} satisfies IconDrawing;

export default icon;
