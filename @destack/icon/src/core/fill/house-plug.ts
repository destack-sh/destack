import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled house-plug core icon. */
const icon = {
    body: '<mask id="cut-house-plug" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-house-plug)"><mask id="cut-house" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 21L10 15.5L14 15.5L14 21" stroke="#000"/></mask><g mask="url(#cut-house)"><path vector-effect="non-scaling-stroke" d="M5 8.83L12 3L19 8.83L19 19.5A1.5 1.5 0 0 1 17.5 21L6.5 21A1.5 1.5 0 0 1 5 19.5L5 8.83Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 10.5L12 3L21 10.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M9.5 2.5L9.5 7M14.5 2.5L14.5 7"/><path vector-effect="non-scaling-stroke" d="M7 7L17 7L17 10.5A5 5 0 0 1 7 10.5L7 7Z"/><path vector-effect="non-scaling-stroke" d="M12 15.5L12 18A3.5 3.5 0 0 0 15.5 21.5L17.5 21.5"/></g>',
} satisfies IconDrawing;

export default icon;
