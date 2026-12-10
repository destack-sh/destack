import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled baseball core icon. */
const icon = {
    body: '<mask id="cut-baseball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 4.8A10 10 0 0 1 7.5 19.2" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 4.8A10 10 0 0 0 16.5 19.2" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.73 8L10.73 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.56 12L11.56 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.73 16L10.73 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.27 8L15.27 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.44 12L14.44 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.27 16L15.27 16" stroke="#000"/></mask><g mask="url(#cut-baseball)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
