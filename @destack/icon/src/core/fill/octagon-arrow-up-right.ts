import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octagon-arrow-up-right core icon. */
const icon = {
    body: '<mask id="cut-octagon-arrow-up-right" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6.5 17.5L17.5 6.5M9 6.5L17.5 6.5L17.5 15"/></g></g></mask><g mask="url(#cut-octagon-arrow-up-right)"><path vector-effect="non-scaling-stroke" d="M8.56 3.69L15.44 3.69L20.31 8.56L20.31 15.44L15.44 20.31L8.56 20.31L3.69 15.44L3.69 8.56L8.56 3.69Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
