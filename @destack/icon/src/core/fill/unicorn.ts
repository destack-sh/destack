import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled unicorn core icon. */
const icon = {
    body: '<mask id="cut-unicorn" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.25 10A0.75 0.75 0 1 1 9.75 10A0.75 0.75 0 1 1 11.25 10ZM14.25 10A0.75 0.75 0 1 1 12.75 10A0.75 0.75 0 1 1 14.25 10ZM11.5 17.75A0.6 0.6 0 1 1 10.3 17.75A0.6 0.6 0 1 1 11.5 17.75ZM13.7 17.75A0.6 0.6 0 1 1 12.5 17.75A0.6 0.6 0 1 1 13.7 17.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-unicorn)"><path vector-effect="non-scaling-stroke" d="M8.75 8C8.75 6.25 10 5 12 5C14 5 15.25 6.25 15.25 8L14.75 15.25A3.25 3.25 0 1 1 9.25 15.25L8.75 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 6.75L7.5 3.75L10.25 5.5M15 6.75L16.5 3.75L13.75 5.5"/><path vector-effect="non-scaling-stroke" d="M11.1 5.1L12 2.25L12.9 5.1L11.1 5.1Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
