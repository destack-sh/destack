import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled contact-round core icon. */
const icon = {
    body: '<mask id="cut-contact-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 10.5A2.5 2.5 0 1 1 9.5 10.5A2.5 2.5 0 1 1 14.5 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 17A4.5 4.5 0 0 1 16.5 17" stroke="#000"/></mask><g mask="url(#cut-contact-round)"><path vector-effect="non-scaling-stroke" d="M5 4L19 4A1.5 1.5 0 0 1 20.5 5.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5.5A1.5 1.5 0 0 1 5 4Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 2.5L8 5.5"/><path vector-effect="non-scaling-stroke" d="M16 2.5L16 5.5"/>',
} satisfies IconDrawing;

export default icon;
