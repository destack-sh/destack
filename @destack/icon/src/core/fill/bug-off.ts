import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bug-off core icon. */
const icon = {
    body: '<mask id="cut-bug-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bug-off)"><path vector-effect="non-scaling-stroke" d="M12 8L12 8A5 5 0 0 1 17 13L17 16A5 5 0 0 1 12 21L12 21A5 5 0 0 1 7 16L7 13A5 5 0 0 1 12 8Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 13L12 21M9 8L9 6.5A3 3 0 0 1 15 6.5L15 8M7 13L3 13M21 13L17 13M3.5 8L7 10.5M20.5 8L17 10.5M3.5 19.5L7.5 17M20.5 19.5L16.5 17"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
