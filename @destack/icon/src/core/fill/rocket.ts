import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rocket core icon. */
const icon = {
    body: '<mask id="cut-rocket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.75 8.5A1.25 1.25 0 1 1 14.25 8.5A1.25 1.25 0 1 1 16.75 8.5Z" stroke="#000"/></mask><g mask="url(#cut-rocket)"><path vector-effect="non-scaling-stroke" d="M12 15L9 12C10.5 7.5 14 4 20.5 3.5C20 10 16.5 13.5 12 15Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 12L5 12L7.5 8.5L11.5 8.5"/><path vector-effect="non-scaling-stroke" d="M12 15L12 19L15.5 16.5L15.5 12.5"/><path vector-effect="non-scaling-stroke" d="M5.5 16C4 17 3.5 19.5 3.5 20.5C4.5 20.5 7 20 8 18.5"/>',
} satisfies IconDrawing;

export default icon;
