import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octagon-divide core icon. */
const icon = {
    body: '<mask id="cut-octagon-divide" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12L19 12"/><path vector-effect="non-scaling-stroke" d="M13.25 6.5A1.25 1.25 0 1 1 10.75 6.5A1.25 1.25 0 1 1 13.25 6.5ZM13.25 17.5A1.25 1.25 0 1 1 10.75 17.5A1.25 1.25 0 1 1 13.25 17.5Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-octagon-divide)"><path vector-effect="non-scaling-stroke" d="M8.56 3.69L15.44 3.69L20.31 8.56L20.31 15.44L15.44 20.31L8.56 20.31L3.69 15.44L3.69 8.56L8.56 3.69Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
