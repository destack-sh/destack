import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cloud-alert core icon. */
const icon = {
    body: '<mask id="cut-cloud-alert" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 9.5L12 13" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.9 15.5A0.9 0.9 0 1 1 11.1 15.5A0.9 0.9 0 1 1 12.9 15.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cloud-alert)"><path vector-effect="non-scaling-stroke" d="M7 18.5A4.5 4.5 0 0 1 6.4 9.54A6 6 0 0 1 17.9 11A3.75 3.75 0 0 1 17.25 18.5L7 18.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
