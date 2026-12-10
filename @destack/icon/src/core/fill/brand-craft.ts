import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-craft core icon. */
const icon = {
    body: '<mask id="cut-brand-craft" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 3.75L10.5 20.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M20 7L14.5 12L20 17" stroke="#000"/></mask><g mask="url(#cut-brand-craft)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
