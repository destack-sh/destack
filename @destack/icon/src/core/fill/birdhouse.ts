import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled birdhouse core icon. */
const icon = {
    body: '<mask id="cut-birdhouse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.25 11.25A2.25 2.25 0 1 1 9.75 11.25A2.25 2.25 0 1 1 14.25 11.25Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.9 15.25A0.9 0.9 0 1 1 11.1 15.25A0.9 0.9 0 1 1 12.9 15.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-birdhouse)"><path vector-effect="non-scaling-stroke" d="M5.5 9.25L12 3.5L18.5 9.25L18.5 17.5L5.5 17.5L5.5 9.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 11L12 3L21 11"/><path vector-effect="non-scaling-stroke" d="M12 17.5L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
