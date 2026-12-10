import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled map-pin-off core icon. */
const icon = {
    body: '<mask id="cut-map-pin-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-map-pin-off)"><mask id="cut-map-pin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 10.25A2.5 2.5 0 1 1 9.5 10.25A2.5 2.5 0 1 1 14.5 10.25Z" stroke="#000"/></mask><g mask="url(#cut-map-pin)"><path vector-effect="non-scaling-stroke" d="M12 21.5C12 21.5 5.5 15.5 5.5 10.5A6.5 6.5 0 0 1 18.5 10.5C18.5 15.5 12 21.5 12 21.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
