import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mailbox core icon. */
const icon = {
    body: '<mask id="cut-mailbox" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 6.5A4.5 4.5 0 0 1 11.5 11L11.5 17.5" stroke="#000"/></mask><g mask="url(#cut-mailbox)"><path vector-effect="non-scaling-stroke" d="M7 6.5L17 6.5A4.5 4.5 0 0 1 21.5 11L21.5 17.5L2.5 17.5L2.5 11A4.5 4.5 0 0 1 7 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 17.5L12 21.5"/><path vector-effect="non-scaling-stroke" d="M15 6.5L15 3L18 3L18 5.5"/>',
} satisfies IconDrawing;

export default icon;
