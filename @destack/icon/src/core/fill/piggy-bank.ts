import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled piggy-bank core icon. */
const icon = {
    body: '<mask id="cut-piggy-bank" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.9 11A0.9 0.9 0 1 1 15.1 11A0.9 0.9 0 1 1 16.9 11Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-piggy-bank)"><path vector-effect="non-scaling-stroke" d="M19 9.5C19.5 8 20.5 7.5 21.5 7.5C21 8.5 21 9.5 21 10L21.5 11L21.5 14L19.5 14.5L18 17L18 20L15 20L15 18L11 18L11 20L8 20L8 17.5C5.5 16 4.5 14 4.5 12C4.5 8.5 8 6 12.5 6C15 6 17.5 7 19 9.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 9.5C2.5 11 3.5 12 5 12"/><path vector-effect="non-scaling-stroke" d="M10.5 6A2.5 2.5 0 0 1 14 3.5"/>',
} satisfies IconDrawing;

export default icon;
