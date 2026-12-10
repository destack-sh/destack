import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cpu-check core icon. */
const icon = {
    body: '<mask id="cut-cpu-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cpu-check)"><mask id="cut-cpu" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.5L14 9.5A0.5 0.5 0 0 1 14.5 10L14.5 14A0.5 0.5 0 0 1 14 14.5L10 14.5A0.5 0.5 0 0 1 9.5 14L9.5 10A0.5 0.5 0 0 1 10 9.5Z" stroke="#000"/></mask><g mask="url(#cut-cpu)"><path vector-effect="non-scaling-stroke" d="M7.5 6L16.5 6A1.5 1.5 0 0 1 18 7.5L18 16.5A1.5 1.5 0 0 1 16.5 18L7.5 18A1.5 1.5 0 0 1 6 16.5L6 7.5A1.5 1.5 0 0 1 7.5 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 2.5L9.5 6M14.5 2.5L14.5 6M9.5 18L9.5 21.5M14.5 18L14.5 21.5M2.5 9.5L6 9.5M2.5 14.5L6 14.5M18 9.5L21.5 9.5M18 14.5L21.5 14.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
