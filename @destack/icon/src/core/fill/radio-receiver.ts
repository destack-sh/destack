import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled radio-receiver core icon. */
const icon = {
    body: '<mask id="cut-radio-receiver" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18.5 14.5A2.5 2.5 0 1 1 13.5 14.5A2.5 2.5 0 1 1 18.5 14.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 13L10 13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 16L10 16" stroke="#000"/></mask><g mask="url(#cut-radio-receiver)"><path vector-effect="non-scaling-stroke" d="M4 9L20 9A1.5 1.5 0 0 1 21.5 10.5L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 10.5A1.5 1.5 0 0 1 4 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 9L17 3.5"/>',
} satisfies IconDrawing;

export default icon;
