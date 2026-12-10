import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the joystick core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 15H19A1.5 1.5 0 0 1 20.5 16.5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V16.5A1.5 1.5 0 0 1 5 15Z"/><path vector-effect="non-scaling-stroke" d="M15.5 6a3.5 3.5 0 1 1 -7 0a3.5 3.5 0 1 1 7 0Z"/><path vector-effect="non-scaling-stroke" d="M12 9.5V15M16.5 15v-1.5H19V15"/>',
} satisfies IconDrawing;

export default icon;
