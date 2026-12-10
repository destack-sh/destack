import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled doghouse core icon. */
const icon = {
    body: '<mask id="cut-doghouse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 20.5L9.5 16A2.5 2.5 0 0 1 14.5 16L14.5 20.5" stroke="#000"/></mask><g mask="url(#cut-doghouse)"><path vector-effect="non-scaling-stroke" d="M5 9L5 20.5L19 20.5L19 9L12 3.5L5 9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 11L12 3.5L21.5 11"/>',
} satisfies IconDrawing;

export default icon;
