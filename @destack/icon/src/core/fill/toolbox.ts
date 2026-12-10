import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled toolbox core icon. */
const icon = {
    body: '<mask id="cut-toolbox" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 14.5L21.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 13L7 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17 13L17 16" stroke="#000"/></mask><g mask="url(#cut-toolbox)"><path vector-effect="non-scaling-stroke" d="M2.5 10L21.5 10L21.5 19.5A1 1 0 0 1 20.5 20.5L3.5 20.5A1 1 0 0 1 2.5 19.5L2.5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 10L8 7A1 1 0 0 1 9 6L15 6A1 1 0 0 1 16 7L16 10"/>',
} satisfies IconDrawing;

export default icon;
