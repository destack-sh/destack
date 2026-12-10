import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled egg-fried core icon. */
const icon = {
    body: '<mask id="cut-egg-fried" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z" stroke="#000"/></mask><g mask="url(#cut-egg-fried)"><path vector-effect="non-scaling-stroke" d="M4.5 13C3 9 6 5 10 4.5C13 4 15 5.5 17 4.5C19 3.5 21 6 20.5 9C20 12.5 21.5 14 19.5 17C17.5 20 13.5 20.5 10.5 19.5C7.5 18.5 6 16.5 4.5 13Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
