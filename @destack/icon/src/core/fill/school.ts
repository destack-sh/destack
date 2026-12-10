import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled school core icon. */
const icon = {
    body: '<mask id="cut-school" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 10A1.75 1.75 0 1 1 10.25 10A1.75 1.75 0 1 1 13.75 10Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 21.5L10.5 17.5L13.5 17.5L13.5 21.5" stroke="#000"/></mask><g mask="url(#cut-school)"><path vector-effect="non-scaling-stroke" d="M7.5 21.5L7.5 9L12 5L16.5 9L16.5 21.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 12.5L2.5 12.5L2.5 21.5M16.5 12.5L21.5 12.5L21.5 21.5"/><path vector-effect="non-scaling-stroke" d="M2.5 21.5L21.5 21.5"/><path vector-effect="non-scaling-stroke" d="M5 15.5L5 18M19 15.5L19 18"/>',
} satisfies IconDrawing;

export default icon;
