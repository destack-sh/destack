import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ufo core icon. */
const icon = {
    body: '<mask id="cut-ufo" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.75 12.5A0.75 0.75 0 1 1 6.25 12.5A0.75 0.75 0 1 1 7.75 12.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.75 13A0.75 0.75 0 1 1 11.25 13A0.75 0.75 0 1 1 12.75 13Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.75 12.5A0.75 0.75 0 1 1 16.25 12.5A0.75 0.75 0 1 1 17.75 12.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-ufo)"><path vector-effect="non-scaling-stroke" d="M8 10.25A4 4 0 0 1 16 10.25" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M2.5 12.5C2.5 11 6.75 9.75 12 9.75C17.25 9.75 21.5 11 21.5 12.5C21.5 14 17.25 15.25 12 15.25C6.75 15.25 2.5 14 2.5 12.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 15.25L7 20.5M15 15.25L17 20.5"/>',
} satisfies IconDrawing;

export default icon;
