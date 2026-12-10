import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lollipop core icon. */
const icon = {
    body: '<mask id="cut-lollipop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 9A1.5 1.5 0 0 1 15 9A3 3 0 0 1 9 9A4.5 4.5 0 0 1 18 9" stroke="#000"/></mask><g mask="url(#cut-lollipop)"><path vector-effect="non-scaling-stroke" d="M18 9A6 6 0 1 1 6 9A6 6 0 1 1 18 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 15L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
