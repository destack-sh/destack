import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled parking-meter core icon. */
const icon = {
    body: '<mask id="cut-parking-meter" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 8.5A3 3 0 0 1 15 8.5L9 8.5ZM12 8.5L13.5 6.5M11 11.25L13 11.25" stroke="#000"/></mask><g mask="url(#cut-parking-meter)"><path vector-effect="non-scaling-stroke" d="M8 3L16 3A2.5 2.5 0 0 1 18.5 5.5L18.5 11.5A2.5 2.5 0 0 1 16 14L8 14A2.5 2.5 0 0 1 5.5 11.5L5.5 5.5A2.5 2.5 0 0 1 8 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 14L12 21M9 21.5L15 21.5"/>',
} satisfies IconDrawing;

export default icon;
