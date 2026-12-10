import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-pause core icon. */
const icon = {
    body: '<mask id="cut-badge-pause" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 4.75L9 4.75A1 1 0 0 1 10 5.75L10 18.25A1 1 0 0 1 9 19.25L7 19.25A1 1 0 0 1 6 18.25L6 5.75A1 1 0 0 1 7 4.75ZM15 4.75L17 4.75A1 1 0 0 1 18 5.75L18 18.25A1 1 0 0 1 17 19.25L15 19.25A1 1 0 0 1 14 18.25L14 5.75A1 1 0 0 1 15 4.75Z"/></g></g></mask><g mask="url(#cut-badge-pause)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
