import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-percent core icon. */
const icon = {
    body: '<mask id="cut-badge-percent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.85 8.15L8.15 15.85" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.35 9.25A1.1 1.1 0 1 1 8.15 9.25A1.1 1.1 0 1 1 10.35 9.25L10.35 9.25ZM15.85 14.75A1.1 1.1 0 1 1 13.65 14.75A1.1 1.1 0 1 1 15.85 14.75L15.85 14.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-badge-percent)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
