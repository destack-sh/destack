import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pagoda core icon. */
const icon = {
    body: '<mask id="cut-pagoda" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 20.5L10.5 17.5L13.5 17.5L13.5 20.5" stroke="#000"/></mask><g mask="url(#cut-pagoda)"><path vector-effect="non-scaling-stroke" d="M6 8L12 4L18 8L6 8Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 8L8 11L16 11L16 8" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4.5 14L8 11L16 11L19.5 14L4.5 14Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M7 14L7 20.5L17 20.5L17 14" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 2L12 4"/><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
