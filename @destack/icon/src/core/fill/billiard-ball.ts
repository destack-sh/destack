import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled billiard-ball core icon. */
const icon = {
    body: '<mask id="cut-billiard-ball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.88 9.5L20.12 9.5A8.5 8.5 0 0 1 20.12 14.5L3.88 14.5A8.5 8.5 0 0 1 3.88 9.5ZM14.5 12A2.5 2.5 0 0 0 9.5 12A2.5 2.5 0 0 0 14.5 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-billiard-ball)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
