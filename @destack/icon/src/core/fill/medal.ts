import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled medal core icon. */
const icon = {
    body: '<mask id="cut-medal" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 12L12 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 13L12 12" stroke="#000"/></mask><g mask="url(#cut-medal)"><path vector-effect="non-scaling-stroke" d="M18 15A6 6 0 1 1 6 15A6 6 0 1 1 18 15Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 2.5L10.5 2.5L12.5 7.5"/><path vector-effect="non-scaling-stroke" d="M16.5 2.5L13.5 2.5L11.5 7.5"/>',
} satisfies IconDrawing;

export default icon;
