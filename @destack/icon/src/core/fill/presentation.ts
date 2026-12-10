import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled presentation core icon. */
const icon = {
    body: '<mask id="cut-presentation" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 12.5L8.5 10.5M12 12.5L12 7.5M15.5 12.5L15.5 9" stroke="#000"/></mask><g mask="url(#cut-presentation)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5L20 14.5A1 1 0 0 1 19 15.5L5 15.5A1 1 0 0 1 4 14.5L4 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 3.5L21.5 3.5"/><path vector-effect="non-scaling-stroke" d="M12 15.5L12 18M8 21.5L12 18L16 21.5"/>',
} satisfies IconDrawing;

export default icon;
