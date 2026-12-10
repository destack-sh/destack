import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hard-drive-download core icon. */
const icon = {
    body: '<mask id="cut-hard-drive-download" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-hard-drive-download)"><mask id="cut-hard-drive" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 16.75L8 16.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 16.75L11.5 16.75" stroke="#000"/></mask><g mask="url(#cut-hard-drive)"><path vector-effect="non-scaling-stroke" d="M4 13L20 13A1.5 1.5 0 0 1 21.5 14.5L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 14.5A1.5 1.5 0 0 1 4 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 13L5.5 4.5L18.5 4.5L21.5 13"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 4L12 19M18 13L12 19L6 13"/></g>',
} satisfies IconDrawing;

export default icon;
