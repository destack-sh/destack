import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled vegan core icon. */
const icon = {
    body: '<mask id="cut-vegan" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 8L12 18C12.5 13.5 14.5 10 17.5 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 8C15.25 8.25 13.75 9.75 13.25 11.75C15.5 11.5 17 10 17.5 8Z" stroke="#000"/></mask><g mask="url(#cut-vegan)"><path vector-effect="non-scaling-stroke" d="M21.5 12A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 1 1 21.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
