import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled diamond-percent core icon. */
const icon = {
    body: '<mask id="cut-diamond-percent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19 5L5 19M9.25 7A2.25 2.25 0 1 1 4.75 7A2.25 2.25 0 1 1 9.25 7ZM19.25 17A2.25 2.25 0 1 1 14.75 17A2.25 2.25 0 1 1 19.25 17Z"/></g></g></mask><g mask="url(#cut-diamond-percent)"><path vector-effect="non-scaling-stroke" d="M12 2.5L21.5 12L12 21.5L2.5 12L12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
