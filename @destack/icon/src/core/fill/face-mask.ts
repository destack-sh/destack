import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-mask core icon. */
const icon = {
    body: '<mask id="cut-face-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 12L15.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 15L15.5 15" stroke="#000"/></mask><g mask="url(#cut-face-mask)"><path vector-effect="non-scaling-stroke" d="M5.5 8.5C9.5 7 14.5 7 18.5 8.5L18.5 14C18.5 17.5 15.5 19.5 12 19.5C8.5 19.5 5.5 17.5 5.5 14L5.5 8.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 9.5C4 9.5 2.5 10 2.5 12C2.5 14.25 4 15.5 6 15.5"/><path vector-effect="non-scaling-stroke" d="M18.5 9.5C20 9.5 21.5 10 21.5 12C21.5 14.25 20 15.5 18 15.5"/>',
} satisfies IconDrawing;

export default icon;
