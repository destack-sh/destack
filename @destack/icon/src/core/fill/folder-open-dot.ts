import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-open-dot core icon. */
const icon = {
    body: '<mask id="cut-folder-open-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.1 15A1.1 1.1 0 1 1 10.9 15A1.1 1.1 0 1 1 13.1 15L13.1 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-folder-open-dot)"><path vector-effect="non-scaling-stroke" d="M2.5 18.5L5.1 11.5A1.5 1.5 0 0 1 6.5 10.5L20.9 10.5A1 1 0 0 1 21.85 11.8L19.65 18.5A1.5 1.5 0 0 1 18.25 19.5L4 19.5A1.5 1.5 0 0 1 2.5 18L2.5 18.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 18.5L2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L18 7.5A1.5 1.5 0 0 1 19.5 9L19.5 10.5"/>',
} satisfies IconDrawing;

export default icon;
