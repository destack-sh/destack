import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rose core icon. */
const icon = {
    body: '<mask id="cut-rose" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 6C9 8.75 10 11 12 13M14.5 6C15 8.75 14 11 12 13M10.75 7.5C11.25 6.6 12.75 6.6 13.25 7.5" stroke="#000"/></mask><g mask="url(#cut-rose)"><path vector-effect="non-scaling-stroke" d="M5.5 4.5C7.25 4.5 8.5 5 9.5 6A3.25 3.25 0 0 1 14.5 6C15.5 5 16.75 4.5 18.5 4.5C18.5 9.5 15.75 13 12 13C8.25 13 5.5 9.5 5.5 4.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 18.5C10.75 16.75 8.75 16.25 7 17C8.25 18.75 10.25 19.25 12 18.5ZM12 16.5C13.25 14.75 15.25 14.25 17 15C15.75 16.75 13.75 17.25 12 16.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 13L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
