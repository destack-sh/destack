import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-bear core icon. */
const icon = {
    body: '<mask id="cut-brand-bear" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 16.75C15 18.15 13.65 19.25 12 19.25C10.35 19.25 9 18.15 9 16.75C9 15.35 10.35 14.25 12 14.25C13.65 14.25 15 15.35 15 16.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.85 11.75A0.85 0.85 0 1 1 8.15 11.75A0.85 0.85 0 1 1 9.85 11.75ZM15.85 11.75A0.85 0.85 0 1 1 14.15 11.75A0.85 0.85 0 1 1 15.85 11.75ZM10.9 15.6L13.1 15.6L12 16.75L10.9 15.6Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-brand-bear)"><path vector-effect="non-scaling-stroke" d="M19.75 13.25A7.75 7.75 0 1 1 4.25 13.25A7.75 7.75 0 1 1 19.75 13.25Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9 6.11A2.75 2.75 0 1 0 5.58 8.92M18.42 8.92A2.75 2.75 0 1 0 15 6.11" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
