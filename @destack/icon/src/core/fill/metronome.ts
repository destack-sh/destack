import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled metronome core icon. */
const icon = {
    body: '<mask id="cut-metronome" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 15.5L17 5.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 17L17 17" stroke="#000"/></mask><g mask="url(#cut-metronome)"><path vector-effect="non-scaling-stroke" d="M9.5 3L14.5 3L19 21.5L5 21.5L9.5 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
