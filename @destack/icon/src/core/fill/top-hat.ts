import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled top-hat core icon. */
const icon = {
    body: '<mask id="cut-top-hat" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 12.5L17 12.5" stroke="#000"/></mask><g mask="url(#cut-top-hat)"><path vector-effect="non-scaling-stroke" d="M7 16L7 5.5A1 1 0 0 1 8 4.5L16 4.5A1 1 0 0 1 17 5.5L17 16" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 17.5C3.5 16.5 7.3 15.5 12 15.5C16.7 15.5 20.5 16.5 20.5 17.5C20.5 18.5 16.7 19.5 12 19.5C7.3 19.5 3.5 18.5 3.5 17.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
