import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled map-pin-house core icon. */
const icon = {
    body: '<mask id="cut-map-pin-house" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 13.5L9 10.5L12 8L15 10.5L15 13.5L9 13.5Z" stroke="#000"/></mask><g mask="url(#cut-map-pin-house)"><path vector-effect="non-scaling-stroke" d="M12 21.5C12 21.5 5 15.5 5 10A7 7 0 0 1 19 10C19 15.5 12 21.5 12 21.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
