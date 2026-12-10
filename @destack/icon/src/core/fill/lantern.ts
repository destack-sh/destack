import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lantern core icon. */
const icon = {
    body: '<mask id="cut-lantern" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 10.75C13 11.75 13.5 12.5 13.5 13.25A1.5 1.5 0 0 1 10.5 13.25C10.5 12.5 11 11.75 12 10.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-lantern)"><path vector-effect="non-scaling-stroke" d="M9 8L15 8A1 1 0 0 1 16 9L16 17.5A1 1 0 0 1 15 18.5L9 18.5A1 1 0 0 1 8 17.5L8 9A1 1 0 0 1 9 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M13.25 3.75A1.25 1.25 0 1 1 10.75 3.75A1.25 1.25 0 1 1 13.25 3.75Z"/><path vector-effect="non-scaling-stroke" d="M8 8L9.5 5L14.5 5L16 8L8 8Z"/><path vector-effect="non-scaling-stroke" d="M7 18.5L17 18.5L17 20.5L7 20.5L7 18.5Z"/>',
} satisfies IconDrawing;

export default icon;
