import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled album core icon. */
const icon = {
    body: '<mask id="cut-album" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11 12A2.5 2.5 0 1 1 6 12A2.5 2.5 0 1 1 11 12Z" stroke="#000"/></mask><g mask="url(#cut-album)"><path vector-effect="non-scaling-stroke" d="M4 4.5L13 4.5A1 1 0 0 1 14 5.5L14 18.5A1 1 0 0 1 13 19.5L4 19.5A1 1 0 0 1 3 18.5L3 5.5A1 1 0 0 1 4 4.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14 5.4A7 7 0 0 1 14 18.6"/>',
} satisfies IconDrawing;

export default icon;
