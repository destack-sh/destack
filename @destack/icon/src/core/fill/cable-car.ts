import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cable-car core icon. */
const icon = {
    body: '<mask id="cut-cable-car" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 14L19.5 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 9L9.5 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 9L14.5 14" stroke="#000"/></mask><g mask="url(#cut-cable-car)"><path vector-effect="non-scaling-stroke" d="M6.5 9L17.5 9A2 2 0 0 1 19.5 11L19.5 18.5A2 2 0 0 1 17.5 20.5L6.5 20.5A2 2 0 0 1 4.5 18.5L4.5 11A2 2 0 0 1 6.5 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3.5L21 7"/><path vector-effect="non-scaling-stroke" d="M12 5.25L12 9"/>',
} satisfies IconDrawing;

export default icon;
