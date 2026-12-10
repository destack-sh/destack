import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cupcake core icon. */
const icon = {
    body: '<mask id="cut-cupcake" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 12.5L10 21M14.5 12.5L14 21" stroke="#000"/></mask><g mask="url(#cut-cupcake)"><path vector-effect="non-scaling-stroke" d="M5 12.5L19 12.5L17 21L7 21L5 12.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 12.5A3 3 0 0 1 6 7A4.5 4.5 0 0 1 14.5 5A3.5 3.5 0 0 1 19 9.5A3 3 0 0 1 19 12.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
