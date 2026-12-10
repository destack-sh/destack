import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled copyleft core icon. */
const icon = {
    body: '<g transform="matrix(-1 0 0 1 24 0)"><mask id="cut-copyright" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 9.75A3.25 3.25 0 1 0 14.5 14.25" stroke="#000"/></mask><g mask="url(#cut-copyright)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
