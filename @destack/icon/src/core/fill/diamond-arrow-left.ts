import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled diamond-arrow-left core icon. */
const icon = {
    body: '<mask id="cut-diamond-arrow-left" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20 12L5 12M11 18L5 12L11 6"/></g></g></mask><g mask="url(#cut-diamond-arrow-left)"><path vector-effect="non-scaling-stroke" d="M12 2.5L21.5 12L12 21.5L2.5 12L12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
