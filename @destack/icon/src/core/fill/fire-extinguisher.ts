import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled fire-extinguisher core icon. */
const icon = {
    body: '<mask id="cut-fire-extinguisher" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 15.5L15.5 15.5" stroke="#000"/></mask><g mask="url(#cut-fire-extinguisher)"><path vector-effect="non-scaling-stroke" d="M6.5 21.5L6.5 12.5A4.5 4.5 0 0 1 15.5 12.5L15.5 21.5L6.5 21.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 8L9.5 5.5L12.5 5.5L12.5 8"/><path vector-effect="non-scaling-stroke" d="M12.5 5.5L17 3.5"/><path vector-effect="non-scaling-stroke" d="M9.5 6.5C7 6.5 4.5 7.5 4.5 11L4.5 13"/>',
} satisfies IconDrawing;

export default icon;
