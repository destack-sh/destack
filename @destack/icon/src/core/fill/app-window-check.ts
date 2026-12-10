import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled app-window-check core icon. */
const icon = {
    body: '<mask id="cut-app-window-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-app-window-check)"><mask id="cut-app-window" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 8.5L21.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 6.25L7 6.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 6.25L10 6.25" stroke="#000"/></mask><g mask="url(#cut-app-window)"><path vector-effect="non-scaling-stroke" d="M4 4L20 4A1.5 1.5 0 0 1 21.5 5.5L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 5.5A1.5 1.5 0 0 1 4 4Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
