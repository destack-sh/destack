import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badge-question-mark core icon. */
const icon = {
    body: '<mask id="cut-badge-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5A2.5 2.5 0 1 1 13 11.8C12.4 12.1 12 12.7 12 13.4L12 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 17A1 1 0 1 1 11 17A1 1 0 1 1 13 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-badge-question-mark)"><path vector-effect="non-scaling-stroke" d="M12 3L14.91 4.98L18.36 5.64L19.02 9.09L21 12L19.02 14.91L18.36 18.36L14.91 19.02L12 21L9.09 19.02L5.64 18.36L4.98 14.91L3 12L4.98 9.09L5.64 5.64L9.09 4.98L12 3Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
