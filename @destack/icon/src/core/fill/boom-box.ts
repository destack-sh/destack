import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled boom-box core icon. */
const icon = {
    body: '<mask id="cut-boom-box" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 14A2.5 2.5 0 1 1 5 14A2.5 2.5 0 1 1 10 14Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M19 14A2.5 2.5 0 1 1 14 14A2.5 2.5 0 1 1 19 14Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 10.5L13.5 10.5" stroke="#000"/></mask><g mask="url(#cut-boom-box)"><path vector-effect="non-scaling-stroke" d="M4 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 9A1.5 1.5 0 0 1 4 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 7.5L6.5 4L17.5 4L19 7.5"/>',
} satisfies IconDrawing;

export default icon;
