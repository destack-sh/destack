import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tags core icon. */
const icon = {
    body: '<mask id="cut-tags" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.75 7.5A1.25 1.25 0 1 1 6.25 7.5A1.25 1.25 0 1 1 8.75 7.5Z" stroke="#000"/></mask><g mask="url(#cut-tags)"><path vector-effect="non-scaling-stroke" d="M3 4.5A1.5 1.5 0 0 1 4.5 3L10.9 3L19 11.1A1.5 1.5 0 0 1 19 13.22L13.22 19A1.5 1.5 0 0 1 11.1 19L3 10.9L3 4.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14.5 3L21.5 10A1.5 1.5 0 0 1 21.5 12.12L16 17.6"/>',
} satisfies IconDrawing;

export default icon;
