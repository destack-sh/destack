import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-dollar-sign core icon. */
const icon = {
    body: '<mask id="cut-square-dollar-sign" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 2.5L12 21.5M16.5 7C15.75 5.5 14.1 4.5 12 4.5C9.25 4.5 7.5 6 7.5 8C7.5 12.75 16.5 10.75 16.5 16C16.5 18.1 14.6 19.5 12 19.5C9.75 19.5 8 18.5 7.25 17"/></g></g></mask><g mask="url(#cut-square-dollar-sign)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
