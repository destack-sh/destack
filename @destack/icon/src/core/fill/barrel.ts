import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled barrel core icon. */
const icon = {
    body: '<mask id="cut-barrel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 8L18.5 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M5.5 16L18.5 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 3.5C9.5 6 9.25 9 9.25 12C9.25 15 9.5 18 10 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 3.5C14.5 6 14.75 9 14.75 12C14.75 15 14.5 18 14 20.5" stroke="#000"/></mask><g mask="url(#cut-barrel)"><path vector-effect="non-scaling-stroke" d="M7 3.5L17 3.5C18.5 6 19 9 19 12C19 15 18.5 18 17 20.5L7 20.5C5.5 18 5 15 5 12C5 9 5.5 6 7 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
