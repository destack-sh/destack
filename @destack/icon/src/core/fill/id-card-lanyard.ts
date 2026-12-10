import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled id-card-lanyard core icon. */
const icon = {
    body: '<mask id="cut-id-card-lanyard" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 12.75A2 2 0 1 1 10 12.75A2 2 0 1 1 14 12.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 18.5C8.6 17 10.2 16 12 16C13.8 16 15.4 17 16 18.5" stroke="#000"/></mask><g mask="url(#cut-id-card-lanyard)"><path vector-effect="non-scaling-stroke" d="M5.5 7.5L18.5 7.5A1.5 1.5 0 0 1 20 9L20 20A1.5 1.5 0 0 1 18.5 21.5L5.5 21.5A1.5 1.5 0 0 1 4 20L4 9A1.5 1.5 0 0 1 5.5 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10 7.5L10 3L14 3L14 7.5"/>',
} satisfies IconDrawing;

export default icon;
