import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled captions-off core icon. */
const icon = {
    body: '<mask id="cut-captions-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-captions-off)"><mask id="cut-captions" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 12.5L9.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12.5L17.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 15.5L13.5 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 15.5L17.5 15.5" stroke="#000"/></mask><g mask="url(#cut-captions)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
