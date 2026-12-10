import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled game-console core icon. */
const icon = {
    body: '<mask id="cut-game-console" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.25 4.5L15.75 4.5A0.75 0.75 0 0 1 16.5 5.25L16.5 10.75A0.75 0.75 0 0 1 15.75 11.5L8.25 11.5A0.75 0.75 0 0 1 7.5 10.75L7.5 5.25A0.75 0.75 0 0 1 8.25 4.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 16.25L12 16.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.25 14.5L10.25 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.1 15.25A0.85 0.85 0 1 1 13.4 15.25A0.85 0.85 0 1 1 15.1 15.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.85 17.25A0.85 0.85 0 1 1 15.15 17.25A0.85 0.85 0 1 1 16.85 17.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-game-console)"><path vector-effect="non-scaling-stroke" d="M7.5 2.5L16.5 2.5A2 2 0 0 1 18.5 4.5L18.5 19.5A2 2 0 0 1 16.5 21.5L7.5 21.5A2 2 0 0 1 5.5 19.5L5.5 4.5A2 2 0 0 1 7.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
