import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled glass-water core icon. */
const icon = {
    body: '<mask id="cut-glass-water" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.75 10C7.75 9 9.75 9 12 10C14.25 11 16.25 11 18.25 10" stroke="#000"/></mask><g mask="url(#cut-glass-water)"><path vector-effect="non-scaling-stroke" d="M5 2.5L19 2.5L17.5 20A1.5 1.5 0 0 1 16 21.5L8 21.5A1.5 1.5 0 0 1 6.5 20L5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
