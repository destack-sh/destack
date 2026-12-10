import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled treasure-map core icon. */
const icon = {
    body: '<mask id="cut-treasure-map" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 16.5L7 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 14L10.75 12.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.5 11.5L14 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 7.5L18.5 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18.5 7.5L15.5 10.5" stroke="#000"/></mask><g mask="url(#cut-treasure-map)"><path vector-effect="non-scaling-stroke" d="M3 6L9 3.5L15 6L21 3.5L21 18L15 20.5L9 18L3 20.5L3 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
