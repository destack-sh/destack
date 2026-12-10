import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled diamond-divide core icon. */
const icon = {
    body: '<mask id="cut-diamond-divide" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12L19 12"/><path vector-effect="non-scaling-stroke" d="M13.25 6.5A1.25 1.25 0 1 1 10.75 6.5A1.25 1.25 0 1 1 13.25 6.5ZM13.25 17.5A1.25 1.25 0 1 1 10.75 17.5A1.25 1.25 0 1 1 13.25 17.5Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-diamond-divide)"><path vector-effect="non-scaling-stroke" d="M12 2.5L21.5 12L12 21.5L2.5 12L12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
