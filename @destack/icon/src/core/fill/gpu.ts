import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled gpu core icon. */
const icon = {
    body: '<mask id="cut-gpu" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.25 11.75A2.75 2.75 0 1 1 6.75 11.75A2.75 2.75 0 1 1 12.25 11.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 10L15 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 10L17.5 13.5" stroke="#000"/></mask><g mask="url(#cut-gpu)"><path vector-effect="non-scaling-stroke" d="M5 6.5L19 6.5A1.5 1.5 0 0 1 20.5 8L20.5 15.5A1.5 1.5 0 0 1 19 17L5 17A1.5 1.5 0 0 1 3.5 15.5L3.5 8A1.5 1.5 0 0 1 5 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 17L7 19.5"/><path vector-effect="non-scaling-stroke" d="M10.5 17L10.5 19.5"/><path vector-effect="non-scaling-stroke" d="M14 17L14 19.5"/>',
} satisfies IconDrawing;

export default icon;
