import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled beef-off core icon. */
const icon = {
    body: '<mask id="cut-beef-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-beef-off)"><mask id="cut-beef" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 9.75A2 2 0 1 1 13 9.75A2 2 0 1 1 17 9.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.75 15.75C9.25 15.25 10.75 14 11.5 12.75" stroke="#000"/></mask><g mask="url(#cut-beef)"><path vector-effect="non-scaling-stroke" d="M14.5 4.5C18.1 4.5 20.5 6.9 20.5 10C20.5 14.9 14.9 19.2 9.1 20.4C6.1 21 3.5 20 3.5 17.5C3.5 15.6 4.9 14.8 6.1 12.9C7.6 10 8.6 4.5 14.5 4.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
