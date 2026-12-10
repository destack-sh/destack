import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled notebook-check core icon. */
const icon = {
    body: '<mask id="cut-notebook-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-notebook-check)"><mask id="cut-notebook" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 2.5L15.5 21.5" stroke="#000"/></mask><g mask="url(#cut-notebook)"><path vector-effect="non-scaling-stroke" d="M6.5 2.5L17.5 2.5A1.5 1.5 0 0 1 19 4L19 20A1.5 1.5 0 0 1 17.5 21.5L6.5 21.5A1.5 1.5 0 0 1 5 20L5 4A1.5 1.5 0 0 1 6.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 6.5L7 6.5"/><path vector-effect="non-scaling-stroke" d="M3 10.5L7 10.5"/><path vector-effect="non-scaling-stroke" d="M3 14.5L7 14.5"/><path vector-effect="non-scaling-stroke" d="M3 18.5L7 18.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
