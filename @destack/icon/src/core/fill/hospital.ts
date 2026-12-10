import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hospital core icon. */
const icon = {
    body: '<mask id="cut-hospital" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6L12 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 8.5L14.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 21.5L9.5 17L14.5 17L14.5 21.5" stroke="#000"/></mask><g mask="url(#cut-hospital)"><path vector-effect="non-scaling-stroke" d="M6 2.5L18 2.5A1.5 1.5 0 0 1 19.5 4L19.5 20A1.5 1.5 0 0 1 18 21.5L6 21.5A1.5 1.5 0 0 1 4.5 20L4.5 4A1.5 1.5 0 0 1 6 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
