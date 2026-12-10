import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled engine core icon. */
const icon = {
    body: '<mask id="cut-engine" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 12.5L13.5 12.5" stroke="#000"/></mask><g mask="url(#cut-engine)"><path vector-effect="non-scaling-stroke" d="M7 8L15 8L17 10L19 10L19 12L20.5 12L20.5 9.5L21.5 9.5L21.5 17L20.5 17L20.5 14.5L19 14.5L19 17L16 17L14 19L9 19L7 17L5.5 17L5.5 14L3.5 14L3.5 18L2.5 18L2.5 9L3.5 9L3.5 13L5.5 13L5.5 10L7 10L7 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11 8L11 5.5M8.5 5.5L13.5 5.5"/>',
} satisfies IconDrawing;

export default icon;
