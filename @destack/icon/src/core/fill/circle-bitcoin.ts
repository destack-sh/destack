import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-bitcoin core icon. */
const icon = {
    body: '<mask id="cut-circle-bitcoin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7.5 4.5L14 4.5A3.5 3.5 0 0 1 14 11.5L7.5 11.5L7.5 4.5ZM7.5 11.5L15 11.5A3.5 3.5 0 0 1 15 18.5L7.5 18.5L7.5 11.5ZM7.5 4.5L7.5 18.5M10 2.5L10 4.5M13.5 2.5L13.5 4.5M10 18.5L10 21M13.5 18.5L13.5 21"/></g></g></mask><g mask="url(#cut-circle-bitcoin)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
