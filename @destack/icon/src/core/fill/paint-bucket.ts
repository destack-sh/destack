import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled paint-bucket core icon. */
const icon = {
    body: '<mask id="cut-paint-bucket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 13.5L16.25 13.5" stroke="#000"/></mask><g mask="url(#cut-paint-bucket)"><path vector-effect="non-scaling-stroke" d="M11.53 4.97A1 1 0 0 0 10.12 4.97L3.97 11.12A1 1 0 0 0 3.97 12.53L9.12 17.68A2 2 0 0 0 11.95 17.68L17.5 12.13L11.53 4.97Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M20 14.5C19.75 15.75 18.25 16.5 18.25 18A1.75 1.75 0 0 0 21.75 18C21.75 16.5 20.25 15.75 20 14.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 3L10.5 7.5"/>',
} satisfies IconDrawing;

export default icon;
