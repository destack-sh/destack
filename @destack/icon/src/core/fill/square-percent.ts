import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-percent core icon. */
const icon = {
    body: '<mask id="cut-square-percent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.85 8.15L8.15 15.85" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.35 9.25A1.1 1.1 0 1 1 8.15 9.25A1.1 1.1 0 1 1 10.35 9.25L10.35 9.25ZM15.85 14.75A1.1 1.1 0 1 1 13.65 14.75A1.1 1.1 0 1 1 15.85 14.75L15.85 14.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-square-percent)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
