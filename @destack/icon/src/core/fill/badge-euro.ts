import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-euro core icon. */
const icon = {
    body: '<mask id="cut-badge-euro" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19.5 4.81A8.44 8.44 0 1 0 19.5 19.19M2.63 9.81L13.88 9.81M2.63 14.19L13.88 14.19"/></g></g></mask><g mask="url(#cut-badge-euro)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
