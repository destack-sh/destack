import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled syringe core icon. */
const icon = {
    body: '<mask id="cut-syringe" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 11.5L10 13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 9L12.5 10.5" stroke="#000"/></mask><g mask="url(#cut-syringe)"><path vector-effect="non-scaling-stroke" d="M14.5 5.5L18.5 9.5L9 19L5 19L5 15L14.5 5.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M18 2.5L21.5 6"/><path vector-effect="non-scaling-stroke" d="M19.75 4.25L16 8"/><path vector-effect="non-scaling-stroke" d="M5 19L2.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
