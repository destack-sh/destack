import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brain core icon. */
const icon = {
    body: '<mask id="cut-brain" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 4.5L12 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 9.5A2 2 0 0 1 10 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 9.5A2 2 0 0 0 14 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 15A2.5 2.5 0 0 0 12 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 15A2.5 2.5 0 0 1 12 14" stroke="#000"/></mask><g mask="url(#cut-brain)"><path vector-effect="non-scaling-stroke" d="M12 4.5A3 3 0 0 0 6.5 5.5A3 3 0 0 0 4 9A3.25 3.25 0 0 0 4.5 14.5A3 3 0 0 0 7 19A3 3 0 0 0 12 20.5L12 4.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 4.5A3 3 0 0 1 17.5 5.5A3 3 0 0 1 20 9A3.25 3.25 0 0 1 19.5 14.5A3 3 0 0 1 17 19A3 3 0 0 1 12 20.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
