import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled potion core icon. */
const icon = {
    body: '<mask id="cut-potion" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 11A1 1 0 1 1 13 11A1 1 0 1 1 15 11Z" stroke="#000"/></mask><g mask="url(#cut-potion)"><path vector-effect="non-scaling-stroke" d="M10.5 2.5L13.5 2.5A1 1 0 0 1 14.5 3.5L14.5 4A1 1 0 0 1 13.5 5L10.5 5A1 1 0 0 1 9.5 4L9.5 3.5A1 1 0 0 1 10.5 2.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10.5 5L10.5 7.66A7 7 0 1 0 13.5 7.66L13.5 5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 14.5A7 7 0 0 0 19 14.5L5 14.5Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
