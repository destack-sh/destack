import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled drama core icon. */
const icon = {
    body: '<mask id="cut-drama" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 8.25C5.5 7.75 6 7.75 6.5 8.25M8.5 8.25C9 7.75 9.5 7.75 10 8.25M5.75 11.25C6.92 12.42 8.08 12.42 9.25 11.25M14.25 11.75C14.75 12.25 15.25 12.25 15.75 11.75M17.25 11.75C17.75 12.25 18.25 12.25 18.75 11.75M15 16.5C16 15.67 17 15.67 18 16.5" stroke="#000"/></mask><g mask="url(#cut-drama)"><path vector-effect="non-scaling-stroke" d="M3 4.75C6 3.5 9 3.5 12 4.75L12 9.75C12 12.75 10 15 7.5 15C5 15 3 12.75 3 9.75L3 4.75Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12.75 8.75C15.5 7.75 18.25 7.75 21 8.75L21 14C21 17 19 19.25 16.5 19.25C14.9 19.25 13.5 18.35 12.7 16.9" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
