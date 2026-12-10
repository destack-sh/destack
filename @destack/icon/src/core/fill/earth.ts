import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled earth core icon. */
const icon = {
    body: '<mask id="cut-earth" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.25 5L7.25 6A2.5 2.5 0 0 0 9.75 8.5A1.75 1.75 0 0 1 11.5 10.25C11.5 11.25 12.25 12 13.25 12A1.75 1.75 0 0 0 15 10.25C15 9.25 15.75 8.5 16.75 8.5L19.75 8.5M3.6 13.5L6 13.5A1.5 1.5 0 0 1 7.5 15L7.5 15.25A1.75 1.75 0 0 0 9.25 17A1.5 1.5 0 0 1 10.75 18.5L10.75 20.4M20.1 15L17.5 15A1.5 1.5 0 0 0 16 16.5L16 19.4" stroke="#000"/></mask><g mask="url(#cut-earth)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
