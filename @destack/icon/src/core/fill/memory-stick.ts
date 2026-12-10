import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled memory-stick core icon. */
const icon = {
    body: '<mask id="cut-memory-stick" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 9.5L6.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 9.5L10.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 9.5L13.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 9.5L17.5 12.5" stroke="#000"/></mask><g mask="url(#cut-memory-stick)"><path vector-effect="non-scaling-stroke" d="M4 6L20 6A1.5 1.5 0 0 1 21.5 7.5L21.5 14.5A1.5 1.5 0 0 1 20 16L4 16A1.5 1.5 0 0 1 2.5 14.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 16L2.5 19"/><path vector-effect="non-scaling-stroke" d="M21.5 16L21.5 19"/><path vector-effect="non-scaling-stroke" d="M6 19L6 16"/><path vector-effect="non-scaling-stroke" d="M10 19L10 16"/><path vector-effect="non-scaling-stroke" d="M14 19L14 16"/><path vector-effect="non-scaling-stroke" d="M18 19L18 16"/>',
} satisfies IconDrawing;

export default icon;
