import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled helicopter core icon. */
const icon = {
    body: '<mask id="cut-helicopter" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 8.75L14 13.5L19.25 13.5" stroke="#000"/></mask><g mask="url(#cut-helicopter)"><path vector-effect="non-scaling-stroke" d="M7.5 8.5L14 8.5A5.5 5.5 0 0 1 19.5 14A2.5 2.5 0 0 1 17 16.5L9.5 16.5A2 2 0 0 1 7.5 14.5L7.5 8.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 12L3 12M3 10L3 14"/><path vector-effect="non-scaling-stroke" d="M12 8.5L12 5M3.5 5L20.5 5"/><path vector-effect="non-scaling-stroke" d="M10.5 16.5L10.5 19.5M16 16.5L16 19.5M7.5 19.5L19 19.5"/>',
} satisfies IconDrawing;

export default icon;
