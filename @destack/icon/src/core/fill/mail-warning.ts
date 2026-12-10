import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mail-warning core icon. */
const icon = {
    body: '<mask id="cut-mail-warning" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3 6.5L12 13L21 6.5" stroke="#000"/></mask><g mask="url(#cut-mail-warning)"><path vector-effect="non-scaling-stroke" d="M21.5 11.5L21.5 6.5A1.5 1.5 0 0 0 20 5L4 5A1.5 1.5 0 0 0 2.5 6.5L2.5 17.5A1.5 1.5 0 0 0 4 19L14 19" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M19 13.5L19 17"/><path vector-effect="non-scaling-stroke" d="M20.1 20A1.1 1.1 0 1 1 17.9 20A1.1 1.1 0 1 1 20.1 20Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
