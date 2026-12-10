import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mosque core icon. */
const icon = {
    body: '<mask id="cut-mosque" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 20.5L10.5 18A1.5 1.5 0 0 1 13.5 18L13.5 20.5" stroke="#000"/></mask><g mask="url(#cut-mosque)"><path vector-effect="non-scaling-stroke" d="M6.5 20.5L6.5 14L17.5 14L17.5 20.5M7 14A5 5 0 0 1 17 14" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 9.5L4.5 7.5L5.5 9.5L5.5 20.5M18.5 20.5L18.5 9.5L19.5 7.5L20.5 9.5L20.5 20.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 20.5L21.5 20.5"/><path vector-effect="non-scaling-stroke" d="M12 9L12 7"/>',
} satisfies IconDrawing;

export default icon;
