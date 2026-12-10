import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled view core icon. */
const icon = {
    body: '<mask id="cut-view" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 12A1.75 1.75 0 1 1 10.25 12A1.75 1.75 0 1 1 13.75 12Z" stroke="#000"/></mask><g mask="url(#cut-view)"><path vector-effect="non-scaling-stroke" d="M18.5 12C18.5 12 16 16 12 16C8 16 5.5 12 5.5 12C5.5 12 8 8 12 8C16 8 18.5 12 18.5 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 3.5L4 3.5A1.5 1.5 0 0 0 2.5 5L2.5 7M19 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 7M5 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 17M19 20.5L20 20.5A1.5 1.5 0 0 0 21.5 19L21.5 17"/>',
} satisfies IconDrawing;

export default icon;
