import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled venetian-mask core icon. */
const icon = {
    body: '<mask id="cut-venetian-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 11C6.5 10 8.25 10 9.25 11.25C8.25 12.25 6.5 12.25 5.5 11Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18.5 11C17.5 10 15.75 10 14.75 11.25C15.75 12.25 17.5 12.25 18.5 11Z" stroke="#000"/></mask><g mask="url(#cut-venetian-mask)"><path vector-effect="non-scaling-stroke" d="M2.5 7.5C5.5 7.5 8.5 8.5 12 10C15.5 8.5 18.5 7.5 21.5 7.5C21.5 12.5 19 16 15.5 16C14 16 13 15 12 13.5C11 15 10 16 8.5 16C5 16 2.5 12.5 2.5 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17.5 15.5L19.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
