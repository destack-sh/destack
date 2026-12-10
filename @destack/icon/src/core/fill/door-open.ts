import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled door-open core icon. */
const icon = {
    body: '<mask id="cut-door-open" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.9 12.25A0.9 0.9 0 1 1 9.1 12.25A0.9 0.9 0 1 1 10.9 12.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-open)"><path vector-effect="non-scaling-stroke" d="M5.5 19.5L5.5 4.75L12 3.25L12 20.75L5.5 19.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 3.5L16.5 3.5A1.5 1.5 0 0 1 18 5L18 20.5M3 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
