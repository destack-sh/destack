import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled usb-c-port core icon. */
const icon = {
    body: '<mask id="cut-usb-c-port" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 12L16.5 12" stroke="#000"/></mask><g mask="url(#cut-usb-c-port)"><path vector-effect="non-scaling-stroke" d="M6.5 8.5L17.5 8.5A3.5 3.5 0 0 1 21 12L21 12A3.5 3.5 0 0 1 17.5 15.5L6.5 15.5A3.5 3.5 0 0 1 3 12L3 12A3.5 3.5 0 0 1 6.5 8.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
