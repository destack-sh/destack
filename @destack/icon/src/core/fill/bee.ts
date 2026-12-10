import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bee core icon. */
const icon = {
    body: '<mask id="cut-bee" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 10.3L9 17.7M12.25 10.3L12.25 17.7" stroke="#000"/></mask><g mask="url(#cut-bee)"><path vector-effect="non-scaling-stroke" d="M17 14A6.5 4 0 1 1 4 14A6.5 4 0 1 1 17 14Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M20.75 13.5A1.75 1.75 0 1 1 17.25 13.5A1.75 1.75 0 1 1 20.75 13.5Z"/><path vector-effect="non-scaling-stroke" d="M9.5 10.25C7.5 6 4.5 5.5 4.5 8C4.5 10.5 7.5 11 9.5 10.25"/><path vector-effect="non-scaling-stroke" d="M12 10.1C12.75 5.6 16 3.6 17.25 6.1C18 7.85 15.25 10.1 12 10.2"/><path vector-effect="non-scaling-stroke" d="M4 14L2.5 14"/>',
} satisfies IconDrawing;

export default icon;
