import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled radius core icon. */
const icon = {
    body: '<mask id="cut-radius" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 12L18 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 12A1.1 1.1 0 1 1 10.9 12A1.1 1.1 0 1 1 13.1 12L13.1 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-radius)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
