import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled star-off core icon. */
const icon = {
    body: '<mask id="cut-star-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-star-off)"><path vector-effect="non-scaling-stroke" d="M12 3.5L14.35 9.26L20.56 9.72L15.8 13.74L17.29 19.78L12 16.5L6.71 19.78L8.2 13.74L3.44 9.72L9.65 9.26L12 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
