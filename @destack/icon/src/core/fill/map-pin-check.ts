import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled map-pin-check core icon. */
const icon = {
    body: '<mask id="cut-map-pin-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-map-pin-check)"><mask id="cut-map-pin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 10.25A2.5 2.5 0 1 1 9.5 10.25A2.5 2.5 0 1 1 14.5 10.25Z" stroke="#000"/></mask><g mask="url(#cut-map-pin)"><path vector-effect="non-scaling-stroke" d="M12 21.5C12 21.5 5.5 15.5 5.5 10.5A6.5 6.5 0 0 1 18.5 10.5C18.5 15.5 12 21.5 12 21.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
