import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled house-heart core icon. */
const icon = {
    body: '<mask id="cut-house-heart" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-house-heart)"><mask id="cut-house" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 21L10 15.5L14 15.5L14 21" stroke="#000"/></mask><g mask="url(#cut-house)"><path vector-effect="non-scaling-stroke" d="M5 8.83L12 3L19 8.83L19 19.5A1.5 1.5 0 0 1 17.5 21L6.5 21A1.5 1.5 0 0 1 5 19.5L5 8.83Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 10.5L12 3L21 10.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
