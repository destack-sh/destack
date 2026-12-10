import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled alien core icon. */
const icon = {
    body: '<mask id="cut-alien" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 10C9.25 10 10.75 11.25 11 13.5C8.75 13.5 7.25 12.25 7 10Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 10C14.75 10 13.25 11.25 13 13.5C15.25 13.5 16.75 12.25 17 10Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-alien)"><path vector-effect="non-scaling-stroke" d="M12 3C16.5 3 19.5 6 19.5 10C19.5 15 15 20.5 12 20.5C9 20.5 4.5 15 4.5 10C4.5 6 7.5 3 12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
