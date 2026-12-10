import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled spinning-top core icon. */
const icon = {
    body: '<mask id="cut-spinning-top" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 11.5C4.5 13.5 7.9 15 12 15C16.1 15 19.5 13.5 19.5 11.5" stroke="#000"/></mask><g mask="url(#cut-spinning-top)"><path vector-effect="non-scaling-stroke" d="M12 21.5L4.5 11.5C4.5 9.5 7.9 8 12 8C16.1 8 19.5 9.5 19.5 11.5L12 21.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 8L12 3"/>',
} satisfies IconDrawing;

export default icon;
