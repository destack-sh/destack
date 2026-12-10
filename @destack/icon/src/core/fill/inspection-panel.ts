import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled inspection-panel core icon. */
const icon = {
    body: '<mask id="cut-inspection-panel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.6 7.5A1.1 1.1 0 1 1 6.4 7.5A1.1 1.1 0 1 1 8.6 7.5ZM17.6 7.5A1.1 1.1 0 1 1 15.4 7.5A1.1 1.1 0 1 1 17.6 7.5ZM8.6 16.5A1.1 1.1 0 1 1 6.4 16.5A1.1 1.1 0 1 1 8.6 16.5ZM17.6 16.5A1.1 1.1 0 1 1 15.4 16.5A1.1 1.1 0 1 1 17.6 16.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-inspection-panel)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
