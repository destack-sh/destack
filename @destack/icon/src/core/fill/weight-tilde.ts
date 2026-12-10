import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled weight-tilde core icon. */
const icon = {
    body: '<mask id="cut-weight-tilde" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 14.5C9.65 13.35 10.85 13.35 12 14.5C13.15 15.65 14.35 15.65 15.5 14.5" stroke="#000"/></mask><g mask="url(#cut-weight-tilde)"><path vector-effect="non-scaling-stroke" d="M6.75 8.25L17.25 8.25A1.5 1.5 0 0 1 18.7 9.4L20.9 18.65A1.5 1.5 0 0 1 19.45 20.5L4.55 20.5A1.5 1.5 0 0 1 3.1 18.65L5.3 9.4A1.5 1.5 0 0 1 6.75 8.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14.75 5.5A2.75 2.75 0 1 1 9.25 5.5A2.75 2.75 0 1 1 14.75 5.5Z"/>',
} satisfies IconDrawing;

export default icon;
