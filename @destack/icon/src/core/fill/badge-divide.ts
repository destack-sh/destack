import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-divide core icon. */
const icon = {
    body: '<mask id="cut-badge-divide" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12L19 12"/><path vector-effect="non-scaling-stroke" d="M13.25 6.5A1.25 1.25 0 1 1 10.75 6.5A1.25 1.25 0 1 1 13.25 6.5ZM13.25 17.5A1.25 1.25 0 1 1 10.75 17.5A1.25 1.25 0 1 1 13.25 17.5Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-badge-divide)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
