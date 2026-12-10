import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled synagogue core icon. */
const icon = {
    body: '<mask id="cut-synagogue" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 20.5L10.5 17.5A1.5 1.5 0 0 1 13.5 17.5L13.5 20.5" stroke="#000"/></mask><g mask="url(#cut-synagogue)"><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 11A2 2 0 0 1 7.5 11L7.5 20.5L3.5 20.5ZM16.5 20.5L16.5 11A2 2 0 0 1 20.5 11L20.5 20.5L16.5 20.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M7.5 20.5L7.5 13L12 10L16.5 13L16.5 20.5L7.5 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 2.5L13.95 5.88L10.05 5.88L12 2.5Z"/><path vector-effect="non-scaling-stroke" d="M12 7L10.05 3.62L13.95 3.62L12 7Z"/><path vector-effect="non-scaling-stroke" d="M2.5 20.5L21.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
