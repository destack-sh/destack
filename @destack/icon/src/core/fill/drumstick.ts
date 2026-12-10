import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled drumstick core icon. */
const icon = {
    body: '<mask id="cut-drumstick" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.71 7.76C13.24 6.52 14.12 5.64 15.36 5.46" stroke="#000"/></mask><g mask="url(#cut-drumstick)"><path vector-effect="non-scaling-stroke" d="M10.41 12.53C11.29 10.59 8.82 7.4 11.65 4.58A5.5 5.5 315 0 1 19.42 12.35C16.6 15.18 13.41 12.71 11.47 13.59" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.41 12.53L8.29 14.65M11.47 13.59L9.35 15.71"/><path vector-effect="non-scaling-stroke" d="M8.29 14.65A2 2 315 1 0 7.58 16.42A2 2 315 1 0 9.35 15.71"/>',
} satisfies IconDrawing;

export default icon;
