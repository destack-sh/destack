import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled broccoli core icon. */
const icon = {
    body: '<mask id="cut-broccoli" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 13L12 16.5M12 15L13.5 13.5" stroke="#000"/></mask><g mask="url(#cut-broccoli)"><path vector-effect="non-scaling-stroke" d="M7 13A3.5 3.5 0 0 1 6 6.25A4 4 0 0 1 12.5 4A3.75 3.75 0 0 1 18.25 7.5A3.25 3.25 0 0 1 17 13L7 13Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 13L10.5 20.5L13.5 20.5L14.5 13" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
