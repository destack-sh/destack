import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled basketball core icon. */
const icon = {
    body: '<mask id="cut-basketball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 3.5L12 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 12L20.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 6C8.4 9.2 8.4 14.8 6 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 6C15.6 9.2 15.6 14.8 18 18" stroke="#000"/></mask><g mask="url(#cut-basketball)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
