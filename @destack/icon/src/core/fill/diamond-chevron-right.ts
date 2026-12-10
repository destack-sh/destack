import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled diamond-chevron-right core icon. */
const icon = {
    body: '<mask id="cut-diamond-chevron-right" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M9.5 5.5L16 12L9.5 18.5"/></g></g></mask><g mask="url(#cut-diamond-chevron-right)"><path vector-effect="non-scaling-stroke" d="M12 2.5L21.5 12L12 21.5L2.5 12L12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
