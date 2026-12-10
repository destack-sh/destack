import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled factory core icon. */
const icon = {
    body: '<mask id="cut-factory" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 17L8 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 17L12.5 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 17L17 17" stroke="#000"/></mask><g mask="url(#cut-factory)"><path vector-effect="non-scaling-stroke" d="M2.5 20.5L2.5 10L7.5 13.5L7.5 10L12.5 13.5L12.5 10L17.5 13.5L17.5 4.5L21.5 4.5L21.5 20.5L2.5 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
