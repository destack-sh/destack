import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled church core icon. */
const icon = {
    body: '<mask id="cut-church" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 20.5L10 16.5A2 2 0 0 1 14 16.5L14 20.5" stroke="#000"/></mask><g mask="url(#cut-church)"><path vector-effect="non-scaling-stroke" d="M12 6.5L7 10.5L7 20.5L17 20.5L17 10.5L12 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 2.5L12 6.5"/><path vector-effect="non-scaling-stroke" d="M10 4.5L14 4.5"/><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 14.5L7 12.5"/><path vector-effect="non-scaling-stroke" d="M20.5 20.5L20.5 14.5L17 12.5"/><path vector-effect="non-scaling-stroke" d="M3.5 20.5L20.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
