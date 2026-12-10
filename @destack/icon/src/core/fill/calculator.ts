import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calculator core icon. */
const icon = {
    body: '<mask id="cut-calculator" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 6.5L16 6.5L16 9.5L8 9.5L8 6.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.75 13A1.25 1.25 0 1 1 7.25 13A1.25 1.25 0 1 1 9.75 13ZM13.25 13A1.25 1.25 0 1 1 10.75 13A1.25 1.25 0 1 1 13.25 13ZM16.75 13A1.25 1.25 0 1 1 14.25 13A1.25 1.25 0 1 1 16.75 13ZM9.75 17A1.25 1.25 0 1 1 7.25 17A1.25 1.25 0 1 1 9.75 17ZM13.25 17A1.25 1.25 0 1 1 10.75 17A1.25 1.25 0 1 1 13.25 17ZM16.75 17A1.25 1.25 0 1 1 14.25 17A1.25 1.25 0 1 1 16.75 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-calculator)"><path vector-effect="non-scaling-stroke" d="M6 2.5L18 2.5A1.5 1.5 0 0 1 19.5 4L19.5 20A1.5 1.5 0 0 1 18 21.5L6 21.5A1.5 1.5 0 0 1 4.5 20L4.5 4A1.5 1.5 0 0 1 6 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
