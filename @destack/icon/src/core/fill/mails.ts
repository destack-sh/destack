import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mails core icon. */
const icon = {
    body: '<mask id="cut-mails" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 4.5L13.5 10L21 4.5" stroke="#000"/></mask><g mask="url(#cut-mails)"><path vector-effect="non-scaling-stroke" d="M7 3L20 3A1.5 1.5 0 0 1 21.5 4.5L21.5 13.5A1.5 1.5 0 0 1 20 15L7 15A1.5 1.5 0 0 1 5.5 13.5L5.5 4.5A1.5 1.5 0 0 1 7 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 7.5L2.5 17.5A1.5 1.5 0 0 0 4 19L18 19"/>',
} satisfies IconDrawing;

export default icon;
