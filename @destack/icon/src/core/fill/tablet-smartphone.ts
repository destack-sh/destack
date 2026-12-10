import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tablet-smartphone core icon. */
const icon = {
    body: '<mask id="cut-tablet-smartphone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.35 15A0.6 0.6 0 1 1 7.15 15A0.6 0.6 0 1 1 8.35 15Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.5 10L19 10A0.5 0.5 0 0 1 19.5 10.5L19.5 10.5A0.5 0.5 0 0 1 19 11L17.5 11A0.5 0.5 0 0 1 17 10.5L17 10.5A0.5 0.5 0 0 1 17.5 10Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 19.25L19.5 19.25" stroke="#000"/></mask><g mask="url(#cut-tablet-smartphone)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L11 3.5A2 2 0 0 1 13 5.5L13 15.5A2 2 0 0 1 11 17.5L4.5 17.5A2 2 0 0 1 2.5 15.5L2.5 5.5A2 2 0 0 1 4.5 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M17 8.5L19.5 8.5A2 2 0 0 1 21.5 10.5L21.5 19.5A2 2 0 0 1 19.5 21.5L17 21.5A2 2 0 0 1 15 19.5L15 10.5A2 2 0 0 1 17 8.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
