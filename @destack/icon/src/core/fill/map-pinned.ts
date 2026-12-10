import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled map-pinned core icon. */
const icon = {
    body: '<mask id="cut-map-pinned" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.25 6.5A1.25 1.25 0 1 1 10.75 6.5A1.25 1.25 0 1 1 13.25 6.5Z" stroke="#000"/></mask><g mask="url(#cut-map-pinned)"><path vector-effect="non-scaling-stroke" d="M12 13.5C12 13.5 7.5 9.5 7.5 6.5A4.5 4.5 0 0 1 16.5 6.5C16.5 9.5 12 13.5 12 13.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 11.5L5 11.5L2.5 20.5L21.5 20.5L19 11.5L16 11.5"/>',
} satisfies IconDrawing;

export default icon;
