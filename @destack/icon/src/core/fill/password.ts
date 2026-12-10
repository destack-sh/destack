import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled password core icon. */
const icon = {
    body: '<mask id="cut-password" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 10.25L6.25 13.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M4.75 11.13L7.75 12.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M4.75 12.88L7.75 11.13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.25 10.25L11.25 13.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.75 11.13L12.75 12.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.75 12.88L12.75 11.13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 9.5L17.5 14.5" stroke="#000"/></mask><g mask="url(#cut-password)"><path vector-effect="non-scaling-stroke" d="M4.5 7L19.5 7A2 2 0 0 1 21.5 9L21.5 15A2 2 0 0 1 19.5 17L4.5 17A2 2 0 0 1 2.5 15L2.5 9A2 2 0 0 1 4.5 7Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
