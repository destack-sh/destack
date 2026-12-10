import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled horse core icon. */
const icon = {
    body: '<mask id="cut-horse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.25 10A0.75 0.75 0 1 1 9.75 10A0.75 0.75 0 1 1 11.25 10Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.25 10A0.75 0.75 0 1 1 12.75 10A0.75 0.75 0 1 1 14.25 10Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 17.75A0.6 0.6 0 1 1 10.3 17.75A0.6 0.6 0 1 1 11.5 17.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.7 17.75A0.6 0.6 0 1 1 12.5 17.75A0.6 0.6 0 1 1 13.7 17.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-horse)"><path vector-effect="non-scaling-stroke" d="M8.75 8C8.75 6.25 10 5 12 5C14 5 15.25 6.25 15.25 8L14.75 15.25A3.25 3.25 0 1 1 9.25 15.25L8.75 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 6.75L8.25 3.25L10.75 5.5M15 6.75L15.75 3.25L13.25 5.5"/><path vector-effect="non-scaling-stroke" d="M12 5L12 7.5"/>',
} satisfies IconDrawing;

export default icon;
