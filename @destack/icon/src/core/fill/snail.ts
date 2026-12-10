import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled snail core icon. */
const icon = {
    body: '<mask id="cut-snail" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 12.25A5 5 0 1 0 15 12.25A3.5 3.5 0 1 0 8 12.25A1.75 1.75 0 0 0 11.5 12.25" stroke="#000"/></mask><g mask="url(#cut-snail)"><path vector-effect="non-scaling-stroke" d="M16.75 12.25A6.75 6.75 0 1 1 3.25 12.25A6.75 6.75 0 1 1 16.75 12.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 19L15 19C18 19 20.5 16.5 20.5 13.5L20.5 8.5A1.5 1.5 0 0 0 17.5 8.5L17.5 13"/><path vector-effect="non-scaling-stroke" d="M18.25 5.5L17.5 3.5"/><path vector-effect="non-scaling-stroke" d="M20.75 5.5L21.5 3.5"/>',
} satisfies IconDrawing;

export default icon;
