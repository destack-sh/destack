import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tent core icon. */
const icon = {
    body: '<mask id="cut-tent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 12.5L8.5 20.5L15.5 20.5L12 12.5Z" stroke="#000"/></mask><g mask="url(#cut-tent)"><path vector-effect="non-scaling-stroke" d="M12 4L2.5 20.5L21.5 20.5L12 4Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 4L11 2.5"/><path vector-effect="non-scaling-stroke" d="M12 4L13 2.5"/>',
} satisfies IconDrawing;

export default icon;
