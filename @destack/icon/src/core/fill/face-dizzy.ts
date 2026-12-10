import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-dizzy core icon. */
const icon = {
    body: '<mask id="cut-face-dizzy" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 8.75L10 10.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 8.75L8 10.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 8.75L16 10.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 8.75L14 10.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 15A1.5 1.5 0 1 1 10.5 15A1.5 1.5 0 1 1 13.5 15Z" stroke="#000"/></mask><g mask="url(#cut-face-dizzy)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
