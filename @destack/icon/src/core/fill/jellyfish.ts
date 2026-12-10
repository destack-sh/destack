import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled jellyfish core icon. */
const icon = {
    body: '<mask id="cut-jellyfish" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 9.5A4 4 0 0 1 11 6.5" stroke="#000"/></mask><g mask="url(#cut-jellyfish)"><path vector-effect="non-scaling-stroke" d="M4.5 11.5A7.5 7.5 0 0 1 19.5 11.5C19.5 12.05 19.05 12.5 18.5 12.5L5.5 12.5C4.95 12.5 4.5 12.05 4.5 11.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 12.5C6.75 14 8.25 15 7.5 16.5C6.75 18 8 19.5 7.5 20.5M12 12.5C11.25 14 12.75 15 12 16.5C11.25 18 12.5 19.5 12 20.5M16.5 12.5C15.75 14 17.25 15 16.5 16.5C15.75 18 17 19.5 16.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
