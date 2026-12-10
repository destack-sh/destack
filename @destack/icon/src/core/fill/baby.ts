import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled baby core icon. */
const icon = {
    body: '<mask id="cut-baby" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 12A1 1 0 1 1 8.25 12A1 1 0 1 1 10.25 12Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.75 12A1 1 0 1 1 13.75 12A1 1 0 1 1 15.75 12Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 15.75C11 17 13 17 14.5 15.75" stroke="#000"/></mask><g mask="url(#cut-baby)"><path vector-effect="non-scaling-stroke" d="M19.75 13A7.75 7.75 0 1 1 4.25 13A7.75 7.75 0 1 1 19.75 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 5.25C11.25 3.75 12.25 2.5 14 2.75"/><path vector-effect="non-scaling-stroke" d="M4.5 11.75A1.4 1.4 0 1 0 4.5 14.25"/><path vector-effect="non-scaling-stroke" d="M19.5 11.75A1.4 1.4 0 1 1 19.5 14.25"/>',
} satisfies IconDrawing;

export default icon;
