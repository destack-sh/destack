import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled car-battery core icon. */
const icon = {
    body: '<mask id="cut-car-battery" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 13.5L9.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 12L8 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 13.5L17.5 13.5" stroke="#000"/></mask><g mask="url(#cut-car-battery)"><path vector-effect="non-scaling-stroke" d="M4.5 7L19.5 7A1.5 1.5 0 0 1 21 8.5L21 18.5A1.5 1.5 0 0 1 19.5 20L4.5 20A1.5 1.5 0 0 1 3 18.5L3 8.5A1.5 1.5 0 0 1 4.5 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 7L6.5 4.5L9.5 4.5L9.5 7"/><path vector-effect="non-scaling-stroke" d="M14.5 7L14.5 4.5L17.5 4.5L17.5 7"/>',
} satisfies IconDrawing;

export default icon;
