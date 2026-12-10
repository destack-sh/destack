import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled octopus core icon. */
const icon = {
    body: '<mask id="cut-octopus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.95 9.75A0.7 0.7 0 1 1 9.55 9.75A0.7 0.7 0 1 1 10.95 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.45 9.75A0.7 0.7 0 1 1 13.05 9.75A0.7 0.7 0 1 1 14.45 9.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-octopus)"><path vector-effect="non-scaling-stroke" d="M7.5 12.5C6.75 11.5 6.5 10.25 6.5 9A5.5 5.5 0 0 1 17.5 9C17.5 10.25 17.25 11.5 16.5 12.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 12.5C9 13.75 15 13.75 16.5 12.5"/><path vector-effect="non-scaling-stroke" d="M7.5 12.5C6.75 14 5.25 15 3.75 14.75A1.25 1.25 0 1 0 4.25 17M16.5 12.5C17.25 14 18.75 15 20.25 14.75A1.25 1.25 0 1 1 19.75 17"/><path vector-effect="non-scaling-stroke" d="M9.75 13.5C10 16.25 9 18.5 7 19.25A1.25 1.25 0 1 0 8.25 21.5M14.25 13.5C14 16.25 15 18.5 17 19.25A1.25 1.25 0 1 1 15.75 21.5"/>',
} satisfies IconDrawing;

export default icon;
