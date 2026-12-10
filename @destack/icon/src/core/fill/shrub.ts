import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shrub core icon. */
const icon = {
    body: '<mask id="cut-shrub" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 20.5L12 15.1M12 17.35L14.25 15.55" stroke="#000"/></mask><g mask="url(#cut-shrub)"><path vector-effect="non-scaling-stroke" d="M5.7 17.35A2.93 2.93 0 0 1 5.03 11.73A3.6 3.6 0 0 1 11.55 9.03A3.6 3.6 0 0 1 18.52 11.28A2.93 2.93 0 0 1 18.3 17.35L5.7 17.35Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.4 20.5L15.6 20.5"/>',
} satisfies IconDrawing;

export default icon;
