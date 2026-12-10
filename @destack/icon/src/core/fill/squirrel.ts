import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled squirrel core icon. */
const icon = {
    body: '<mask id="cut-squirrel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 15.5L18 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18.4 9A0.9 0.9 0 1 1 16.6 9A0.9 0.9 0 1 1 18.4 9Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-squirrel)"><path vector-effect="non-scaling-stroke" d="M16.5 20.5L9.5 20.5C8 17.5 9 14 12 12L13.5 10.5C13 8.5 14 7 15.5 6.25L15.5 4L17.25 6.25C19.25 6.25 20.5 7.75 20.5 9.75L19 11C19.5 12.5 19 14 18 15C19 16.5 18.75 19 16.5 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 20.5C5 20.5 2.5 16.5 3.5 12.5C4.5 8.5 7 7.5 5 4C9 3.5 12.5 6.5 12 12"/>',
} satisfies IconDrawing;

export default icon;
