import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled contact core icon. */
const icon = {
    body: '<mask id="cut-contact" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.25 10.5A2.25 2.25 0 1 1 9.75 10.5A2.25 2.25 0 1 1 14.25 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 17.5C8 15 9.75 13.75 12 13.75C14.25 13.75 16 15 16.5 17.5" stroke="#000"/></mask><g mask="url(#cut-contact)"><path vector-effect="non-scaling-stroke" d="M5 4L19 4A1.5 1.5 0 0 1 20.5 5.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5.5A1.5 1.5 0 0 1 5 4Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 2.5L8 5.5"/><path vector-effect="non-scaling-stroke" d="M16 2.5L16 5.5"/>',
} satisfies IconDrawing;

export default icon;
