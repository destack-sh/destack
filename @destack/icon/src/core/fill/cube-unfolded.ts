import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cube-unfolded core icon. */
const icon = {
    body: '<mask id="cut-cube-unfolded" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.75 9.88L7.75 14.13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9.88L12 14.13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.25 9.88L16.25 14.13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.75 9.88L12 9.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.75 14.13L12 14.13" stroke="#000"/></mask><g mask="url(#cut-cube-unfolded)"><path vector-effect="non-scaling-stroke" d="M7.75 5.63L12 5.63L12 9.88L20.5 9.88L20.5 14.13L12 14.13L12 18.38L7.75 18.38L7.75 14.13L3.5 14.13L3.5 9.88L7.75 9.88L7.75 5.63Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
