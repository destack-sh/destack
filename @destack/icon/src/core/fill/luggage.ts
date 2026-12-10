import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled luggage core icon. */
const icon = {
    body: '<mask id="cut-luggage" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5L9.5 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 9.5L14.5 15.5" stroke="#000"/></mask><g mask="url(#cut-luggage)"><path vector-effect="non-scaling-stroke" d="M8 6L16 6A2 2 0 0 1 18 8L18 17A2 2 0 0 1 16 19L8 19A2 2 0 0 1 6 17L6 8A2 2 0 0 1 8 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 6L9.5 3.5L14.5 3.5L14.5 6"/><path vector-effect="non-scaling-stroke" d="M9.4 21A0.9 0.9 0 1 1 7.6 21A0.9 0.9 0 1 1 9.4 21Z" fill="currentColor" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.4 21A0.9 0.9 0 1 1 14.6 21A0.9 0.9 0 1 1 16.4 21Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
