import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octagon-question-mark core icon. */
const icon = {
    body: '<mask id="cut-octagon-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5A3.5 3.5 0 1 1 13.4 11.7C12.55 12.1 12 12.95 12 13.9L12 14.75"/></g><path vector-effect="non-scaling-stroke" d="M13.1 15.57a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-octagon-question-mark)"><path vector-effect="non-scaling-stroke" d="M8.56 3.69L15.44 3.69L20.31 8.56L20.31 15.44L15.44 20.31L8.56 20.31L3.69 15.44L3.69 8.56L8.56 3.69Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
