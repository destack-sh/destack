import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled humidity core icon. */
const icon = {
    body: '<mask id="cut-humidity" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 17.5L14 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.1 13A0.85 0.85 0 1 1 9.4 13A0.85 0.85 0 1 1 11.1 13Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.6 17A0.85 0.85 0 1 1 12.9 17A0.85 0.85 0 1 1 14.6 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-humidity)"><path vector-effect="non-scaling-stroke" d="M12 2.5C9 6.5 5.5 9.75 5.5 14A6.5 6.5 0 0 0 18.5 14C18.5 9.75 15 6.5 12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
