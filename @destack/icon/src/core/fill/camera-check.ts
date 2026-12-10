import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled camera-check core icon. */
const icon = {
    body: '<mask id="cut-camera-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-camera-check)"><mask id="cut-camera" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 13.5A3.5 3.5 0 1 1 8.5 13.5A3.5 3.5 0 1 1 15.5 13.5Z" stroke="#000"/></mask><g mask="url(#cut-camera)"><path vector-effect="non-scaling-stroke" d="M4 7L8 7L9.5 4L14.5 4L16 7L20 7A1.5 1.5 0 0 1 21.5 8.5L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
