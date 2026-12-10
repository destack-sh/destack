import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled keyboard core icon. */
const icon = {
    body: '<mask id="cut-keyboard" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 9.5L7.5 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5L11 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 9.5L14.5 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 9.5L18 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 12.5L7.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 12.5L11 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 12.5L14.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 12.5L18 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 15.5L16 15.5" stroke="#000"/></mask><g mask="url(#cut-keyboard)"><path vector-effect="non-scaling-stroke" d="M4 5.5L20 5.5A1.5 1.5 0 0 1 21.5 7L21.5 17A1.5 1.5 0 0 1 20 18.5L4 18.5A1.5 1.5 0 0 1 2.5 17L2.5 7A1.5 1.5 0 0 1 4 5.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
