import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled screen-share core icon. */
const icon = {
    body: '<mask id="cut-screen-share" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 13L12 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 9.5L12 6.5L15 9.5" stroke="#000"/></mask><g mask="url(#cut-screen-share)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/>',
} satisfies IconDrawing;

export default icon;
