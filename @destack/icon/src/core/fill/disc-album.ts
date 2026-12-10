import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled disc-album core icon. */
const icon = {
    body: '<mask id="cut-disc-album" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.5 12A5.5 5.5 0 1 1 6.5 12A5.5 5.5 0 1 1 17.5 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 12A1.1 1.1 0 1 1 10.9 12A1.1 1.1 0 1 1 13.1 12L13.1 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-disc-album)"><path vector-effect="non-scaling-stroke" d="M4.5 3L19.5 3A1.5 1.5 0 0 1 21 4.5L21 19.5A1.5 1.5 0 0 1 19.5 21L4.5 21A1.5 1.5 0 0 1 3 19.5L3 4.5A1.5 1.5 0 0 1 4.5 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
