import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled koala core icon. */
const icon = {
    body: '<mask id="cut-koala" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.55 12A0.8 0.8 0 1 1 7.95 12A0.8 0.8 0 1 1 9.55 12ZM16.05 12A0.8 0.8 0 1 1 14.45 12A0.8 0.8 0 1 1 16.05 12ZM12 12.5C13.25 12.5 13.75 14 13.75 15.5C13.75 17 13 17.75 12 17.75C11 17.75 10.25 17 10.25 15.5C10.25 14 10.75 12.5 12 12.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-koala)"><path vector-effect="non-scaling-stroke" d="M18.5 13.5A6.5 6.5 0 1 1 5.5 13.5A6.5 6.5 0 1 1 18.5 13.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.74 11.75A3.25 3.25 0 1 0 8.92 7.78M15.08 7.78A3.25 3.25 0 1 0 18.26 11.75" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
