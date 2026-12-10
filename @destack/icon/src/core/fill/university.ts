import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled university core icon. */
const icon = {
    body: '<mask id="cut-university" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.25 7.25A1.25 1.25 0 1 1 10.75 7.25A1.25 1.25 0 1 1 13.25 7.25Z" stroke="#000"/></mask><g mask="url(#cut-university)"><path vector-effect="non-scaling-stroke" d="M2.5 10L12 3.5L21.5 10L2.5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 10L5.5 18.5M12 10L12 18.5M18.5 10L18.5 18.5"/><path vector-effect="non-scaling-stroke" d="M3.5 18.5L20.5 18.5M2.5 21.5L21.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
