import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled candy-off core icon. */
const icon = {
    body: '<mask id="cut-candy-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-candy-off)"><mask id="cut-candy" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.35 10.28L15.65 13.72" stroke="#000"/></mask><g mask="url(#cut-candy)"><path vector-effect="non-scaling-stroke" d="M15.48 9.56A4.25 4.25 325 1 1 8.52 14.44A4.25 4.25 325 1 1 15.48 9.56Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.52 14.44L2.62 14.3C3.3 16.57 4.73 18.62 6.64 20.03L8.52 14.44Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.48 9.56L17.36 3.97C19.27 5.38 20.7 7.43 21.38 9.7L15.48 9.56Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
