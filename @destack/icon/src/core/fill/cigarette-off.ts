import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cigarette-off core icon. */
const icon = {
    body: '<mask id="cut-cigarette-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cigarette-off)"><mask id="cut-cigarette" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 14.75L15.5 18.75" stroke="#000"/></mask><g mask="url(#cut-cigarette)"><path vector-effect="non-scaling-stroke" d="M3.25 14.75L20.75 14.75A0.75 0.75 0 0 1 21.5 15.5L21.5 18A0.75 0.75 0 0 1 20.75 18.75L3.25 18.75A0.75 0.75 0 0 1 2.5 18L2.5 15.5A0.75 0.75 0 0 1 3.25 14.75Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M18 5.25C18 7.25 20 7.25 20 9.25C20 11.25 18 11.25 18 13.25M15 7.25C15 8.75 16.5 8.75 16.5 10.25"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
