import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hop-off core icon. */
const icon = {
    body: '<mask id="cut-hop-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-hop-off)"><mask id="cut-hop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.25 11L12 14L16.75 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 15.75L12 18.5L16.5 15.75" stroke="#000"/></mask><g mask="url(#cut-hop)"><path vector-effect="non-scaling-stroke" d="M12 5.5C15.25 7 17.25 10 17.25 13.75C17.25 17.5 15.25 20.25 12 22C8.75 20.25 6.75 17.5 6.75 13.75C6.75 10 8.75 7 12 5.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 5.5C12.5 3.5 14.25 2.25 16.75 2.5C16.25 4.5 14.5 5.75 12 5.5Z"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
