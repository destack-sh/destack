import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octagon-dollar-sign core icon. */
const icon = {
    body: '<mask id="cut-octagon-dollar-sign" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 2.5L12 21.5M16.5 7C15.75 5.5 14.1 4.5 12 4.5C9.25 4.5 7.5 6 7.5 8C7.5 12.75 16.5 10.75 16.5 16C16.5 18.1 14.6 19.5 12 19.5C9.75 19.5 8 18.5 7.25 17"/></g></g></mask><g mask="url(#cut-octagon-dollar-sign)"><path vector-effect="non-scaling-stroke" d="M8.56 3.69L15.44 3.69L20.31 8.56L20.31 15.44L15.44 20.31L8.56 20.31L3.69 15.44L3.69 8.56L8.56 3.69Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
