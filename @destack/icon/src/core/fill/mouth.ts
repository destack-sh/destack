import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mouth core icon. */
const icon = {
    body: '<mask id="cut-mouth" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 12L21.5 12" stroke="#000"/></mask><g mask="url(#cut-mouth)"><path vector-effect="non-scaling-stroke" d="M2.5 12C5.5 9 8 8 9.5 8.5C10.4 8.8 11 9.25 12 9.25C13 9.25 13.6 8.8 14.5 8.5C16 8 18.5 9 21.5 12C18.5 15.5 15.5 17 12 17C8.5 17 5.5 15.5 2.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
