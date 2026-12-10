import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dolphin core icon. */
const icon = {
    body: '<mask id="cut-dolphin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.7 11A0.7 0.7 0 1 1 16.3 11A0.7 0.7 0 1 1 17.7 11Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19.5 13.25L21.5 13.25" stroke="#000"/></mask><g mask="url(#cut-dolphin)"><path vector-effect="non-scaling-stroke" d="M3 14.5C5 14.25 6.5 14 7.5 12.5C9.5 9.25 12.5 7.75 16 8.5L17.75 6L18.25 9.25C19.75 10.25 20.75 11.75 21.5 13.5C20 12.75 18.5 12.5 17 12.75C14.75 13.25 12.5 15.25 10.5 17L10.75 19.5L8.25 17.75C6.75 18.5 5.25 18.5 3.75 17.75C4.5 16.75 4.5 15.25 3.5 14.5L3 14.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
