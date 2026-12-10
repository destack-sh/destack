import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled server-crash core icon. */
const icon = {
    body: '<mask id="cut-server-crash" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.6 7.25A1.1 1.1 0 1 1 5.4 7.25A1.1 1.1 0 1 1 7.6 7.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-server-crash)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 9.5A1.5 1.5 0 0 1 20 11L4 11A1.5 1.5 0 0 1 2.5 9.5L2.5 5A1.5 1.5 0 0 1 4 3.5ZM10 13L4 13A1.5 1.5 0 0 0 2.5 14.5L2.5 19A1.5 1.5 0 0 0 4 20.5L10 20.5M14 13L20 13A1.5 1.5 0 0 1 21.5 14.5L21.5 19A1.5 1.5 0 0 1 20 20.5L14 20.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M13 11.5L10.5 15.5L13.5 15.5L11 20.5"/>',
} satisfies IconDrawing;

export default icon;
