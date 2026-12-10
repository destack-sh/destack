import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled raccoon core icon. */
const icon = {
    body: '<mask id="cut-raccoon" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.75 12.5C6.25 10.5 8.25 10 9.75 11L12 12.25L14.25 11C15.75 10 17.75 10.5 19.25 12.5C18 14 16.25 14.75 14.25 14.25L12 13.5L9.75 14.25C7.75 14.75 6 14 4.75 12.5ZM9.75 12.25A0.75 0.75 0 1 1 8.25 12.25A0.75 0.75 0 1 1 9.75 12.25ZM15.75 12.25A0.75 0.75 0 1 1 14.25 12.25A0.75 0.75 0 1 1 15.75 12.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13 17.5A1 1 0 1 1 11 17.5A1 1 0 1 1 13 17.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-raccoon)"><path vector-effect="non-scaling-stroke" d="M4.5 13L5 5.5L8.5 7.75L15.5 7.75L19 5.5L19.5 13C19.5 16 16 20 12 20.5C8 20 4.5 16 4.5 13Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
