import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled heart-crack core icon. */
const icon = {
    body: '<mask id="cut-heart-crack" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.5L10 11L13.5 13L11 17" stroke="#000"/></mask><g mask="url(#cut-heart-crack)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
