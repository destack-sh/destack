import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled balloon core icon. */
const icon = {
    body: '<mask id="cut-balloon" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.25 6.5A3.25 3.25 0 0 1 11.5 4.75" stroke="#000"/></mask><g mask="url(#cut-balloon)"><path vector-effect="non-scaling-stroke" d="M12 15.5C15.6 15.5 18.5 12.3 18.5 8.75A6.5 6.5 0 0 0 5.5 8.75C5.5 12.3 8.4 15.5 12 15.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 15.5L10.75 17.25L13.25 17.25L12 15.5Z"/><path vector-effect="non-scaling-stroke" d="M12 17.25C12 19.25 10 19.25 10 21.5"/>',
} satisfies IconDrawing;

export default icon;
