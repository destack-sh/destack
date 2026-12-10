import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-bitcoin core icon. */
const icon = {
    body: '<mask id="cut-badge-bitcoin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7.5 4.5L14 4.5A3.5 3.5 0 0 1 14 11.5L7.5 11.5L7.5 4.5ZM7.5 11.5L15 11.5A3.5 3.5 0 0 1 15 18.5L7.5 18.5L7.5 11.5ZM7.5 4.5L7.5 18.5M10 2.5L10 4.5M13.5 2.5L13.5 4.5M10 18.5L10 21M13.5 18.5L13.5 21"/></g></g></mask><g mask="url(#cut-badge-bitcoin)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
