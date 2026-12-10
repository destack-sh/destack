import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-russian-ruble core icon. */
const icon = {
    body: '<mask id="cut-circle-russian-ruble" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8 20.5L8 3.5L13.5 3.5A4.5 4.5 0 0 1 13.5 12.5L5.5 12.5M5.5 16.5L14.5 16.5"/></g></g></mask><g mask="url(#cut-circle-russian-ruble)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
