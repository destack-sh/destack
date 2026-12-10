import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled layers-arrow-down core icon. */
const icon = {
    body: '<mask id="cut-layers-arrow-down" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-layers-arrow-down)"><path vector-effect="non-scaling-stroke" d="M12 4L20.5 8.5L12 13L3.5 8.5L12 4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 12.5L12 17L20.5 12.5"/><path vector-effect="non-scaling-stroke" d="M3.5 16.5L12 21L20.5 16.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 4L12 19M18 13L12 19L6 13"/></g>',
} satisfies IconDrawing;

export default icon;
