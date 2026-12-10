import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled train-front core icon. */
const icon = {
    body: '<mask id="cut-train-front" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 5L15.5 5A1 1 0 0 1 16.5 6L16.5 8.5A1 1 0 0 1 15.5 9.5L8.5 9.5A1 1 0 0 1 7.5 8.5L7.5 6A1 1 0 0 1 8.5 5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.9 13.75A0.9 0.9 0 1 1 8.1 13.75A0.9 0.9 0 1 1 9.9 13.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.9 13.75A0.9 0.9 0 1 1 14.1 13.75A0.9 0.9 0 1 1 15.9 13.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-train-front)"><path vector-effect="non-scaling-stroke" d="M8 2.5L16 2.5A2.5 2.5 0 0 1 18.5 5L18.5 15A2.5 2.5 0 0 1 16 17.5L8 17.5A2.5 2.5 0 0 1 5.5 15L5.5 5A2.5 2.5 0 0 1 8 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 17.5L7 21.5M15.5 17.5L17 21.5"/>',
} satisfies IconDrawing;

export default icon;
