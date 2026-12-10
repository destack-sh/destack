import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tripod core icon. */
const icon = {
    body: '<mask id="cut-tripod" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 5.75A1.75 1.75 0 1 1 10.25 5.75A1.75 1.75 0 1 1 13.75 5.75Z" stroke="#000"/></mask><g mask="url(#cut-tripod)"><path vector-effect="non-scaling-stroke" d="M8 2.5L16 2.5A1.5 1.5 0 0 1 17.5 4L17.5 7.5A1.5 1.5 0 0 1 16 9L8 9A1.5 1.5 0 0 1 6.5 7.5L6.5 4A1.5 1.5 0 0 1 8 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 9L12 13"/><path vector-effect="non-scaling-stroke" d="M12 13L6 21.5M12 13L18 21.5M12 13L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
