import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-text-sparkles core icon. */
const icon = {
    body: '<mask id="cut-file-text-sparkles" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-file-text-sparkles)"><mask id="cut-file-text" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 11.5L15.5 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 14.5L15.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 17.5L12.5 17.5" stroke="#000"/></mask><g mask="url(#cut-file-text)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3C12.9 8.6 15.4 11.1 21 12C15.4 12.9 12.9 15.4 12 21C11.1 15.4 8.6 12.9 3 12C8.6 11.1 11.1 8.6 12 3Z"/></g>',
} satisfies IconDrawing;

export default icon;
