import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled crab core icon. */
const icon = {
    body: '<mask id="cut-crab" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.15 8A0.65 0.65 0 1 1 9.85 8A0.65 0.65 0 1 1 11.15 8Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.15 8A0.65 0.65 0 1 1 12.85 8A0.65 0.65 0 1 1 14.15 8Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-crab)"><path vector-effect="non-scaling-stroke" d="M5 14C5 11.5 8 10 12 10C16 10 19 11.5 19 14C19 16.5 16 18.5 12 18.5C8 18.5 5 16.5 5 14Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.6 16L3.25 17.5M7 17.6L5.25 19.75M18.4 16L20.75 17.5M17 17.6L18.75 19.75"/><path vector-effect="non-scaling-stroke" d="M7.5 10.75L5.75 8M16.5 10.75L18.25 8"/><path vector-effect="non-scaling-stroke" d="M5.75 8C4 7.75 3.25 6.25 3.75 4.75L5.5 6L6.25 4C7.75 4.75 7.5 7.25 5.75 8ZM18.25 8C20 7.75 20.75 6.25 20.25 4.75L18.5 6L17.75 4C16.25 4.75 16.5 7.25 18.25 8Z"/><path vector-effect="non-scaling-stroke" d="M10.5 10.25L10.5 8.5M13.5 10.25L13.5 8.5"/>',
} satisfies IconDrawing;

export default icon;
