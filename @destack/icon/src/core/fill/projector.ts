import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled projector core icon. */
const icon = {
    body: '<mask id="cut-projector" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18 13.25A2.5 2.5 0 1 1 13 13.25A2.5 2.5 0 1 1 18 13.25Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 13.25L9 13.25" stroke="#000"/></mask><g mask="url(#cut-projector)"><path vector-effect="non-scaling-stroke" d="M4 9L20 9A1.5 1.5 0 0 1 21.5 10.5L21.5 16A1.5 1.5 0 0 1 20 17.5L4 17.5A1.5 1.5 0 0 1 2.5 16L2.5 10.5A1.5 1.5 0 0 1 4 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 17.5L5 19.5"/><path vector-effect="non-scaling-stroke" d="M19 17.5L19 19.5"/><path vector-effect="non-scaling-stroke" d="M15.5 9L15.5 6"/>',
} satisfies IconDrawing;

export default icon;
