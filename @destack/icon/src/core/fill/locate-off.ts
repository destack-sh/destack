import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled locate-off core icon. */
const icon = {
    body: '<mask id="cut-locate-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-locate-off)"><path vector-effect="non-scaling-stroke" d="M18.5 12A6.5 6.5 0 1 1 5.5 12A6.5 6.5 0 1 1 18.5 12Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 5.5"/><path vector-effect="non-scaling-stroke" d="M12 18.5L12 21.5"/><path vector-effect="non-scaling-stroke" d="M2.5 12L5.5 12"/><path vector-effect="non-scaling-stroke" d="M18.5 12L21.5 12"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
