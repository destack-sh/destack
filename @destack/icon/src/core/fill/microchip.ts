import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled microchip core icon. */
const icon = {
    body: '<mask id="cut-microchip" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 7L13.75 7A0.75 0.75 0 0 1 14.5 7.75L14.5 10.25A0.75 0.75 0 0 1 13.75 11L10.25 11A0.75 0.75 0 0 1 9.5 10.25L9.5 7.75A0.75 0.75 0 0 1 10.25 7Z" stroke="#000"/></mask><g mask="url(#cut-microchip)"><path vector-effect="non-scaling-stroke" d="M8.5 3.5L15.5 3.5A1.5 1.5 0 0 1 17 5L17 19A1.5 1.5 0 0 1 15.5 20.5L8.5 20.5A1.5 1.5 0 0 1 7 19L7 5A1.5 1.5 0 0 1 8.5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 7.5L4 7.5"/><path vector-effect="non-scaling-stroke" d="M7 12L4 12"/><path vector-effect="non-scaling-stroke" d="M7 16.5L4 16.5"/><path vector-effect="non-scaling-stroke" d="M17 7.5L20 7.5"/><path vector-effect="non-scaling-stroke" d="M17 12L20 12"/><path vector-effect="non-scaling-stroke" d="M17 16.5L20 16.5"/>',
} satisfies IconDrawing;

export default icon;
