import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled amplifier core icon. */
const icon = {
    body: '<mask id="cut-amplifier" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 8L20.5 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.6 6A0.6 0.6 0 1 1 6.4 6A0.6 0.6 0 1 1 7.6 6Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.1 6A0.6 0.6 0 1 1 8.9 6A0.6 0.6 0 1 1 10.1 6Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.6 6A0.6 0.6 0 1 1 11.4 6A0.6 0.6 0 1 1 12.6 6Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.25 14.25A4.25 4.25 0 1 1 7.75 14.25A4.25 4.25 0 1 1 16.25 14.25Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 14.25A1 1 0 1 1 11 14.25A1 1 0 1 1 13 14.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-amplifier)"><path vector-effect="non-scaling-stroke" d="M5 4L19 4A1.5 1.5 0 0 1 20.5 5.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5.5A1.5 1.5 0 0 1 5 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
