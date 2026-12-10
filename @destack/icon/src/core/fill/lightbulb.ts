import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lightbulb core icon. */
const icon = {
    body: '<mask id="cut-lightbulb" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 12.5L12 11L13.5 12.5L13.5 16.5M10.5 12.5L10.5 16.5" stroke="#000"/></mask><g mask="url(#cut-lightbulb)"><path vector-effect="non-scaling-stroke" d="M12 3A6 6 0 0 0 8.4 13.8C9.05 14.3 9.5 15.05 9.5 15.9L9.5 16.5L14.5 16.5L14.5 15.9C14.5 15.05 14.95 14.3 15.6 13.8A6 6 0 0 0 12 3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 19L14.5 19M10.5 21.5L13.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
