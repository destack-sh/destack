import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mouse-off core icon. */
const icon = {
    body: '<mask id="cut-mouse-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mouse-off)"><mask id="cut-mouse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 10.5L18.5 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 4.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9L12 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 4.5L12 4.5A1 1 0 0 1 13 5.5L13 8A1 1 0 0 1 12 9L12 9A1 1 0 0 1 11 8L11 5.5A1 1 0 0 1 12 4.5Z" stroke="#000"/></mask><g mask="url(#cut-mouse)"><path vector-effect="non-scaling-stroke" d="M12 2.5C15.75 2.5 18.5 5.5 18.5 10L18.5 14C18.5 18.25 15.75 21.5 12 21.5C8.25 21.5 5.5 18.25 5.5 14L5.5 10C5.5 5.5 8.25 2.5 12 2.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
