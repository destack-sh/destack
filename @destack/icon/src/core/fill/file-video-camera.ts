import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-video-camera core icon. */
const icon = {
    body: '<mask id="cut-file-video-camera" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4 6L14 6A1.5 1.5 0 0 1 15.5 7.5L15.5 16.5A1.5 1.5 0 0 1 14 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z"/><path vector-effect="non-scaling-stroke" d="M15.5 10.5L21.5 7L21.5 17L15.5 13.5"/></g></g></mask><g mask="url(#cut-file-video-camera)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
