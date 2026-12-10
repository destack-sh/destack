import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tickets-plane core icon. */
const icon = {
    body: '<mask id="cut-tickets-plane" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-tickets-plane)"><path vector-effect="non-scaling-stroke" d="M4 12.5L4 11A1.5 1.5 0 0 1 5.5 9.5L17.5 9.5A1.5 1.5 0 0 1 19 11L19 12.5A2.5 2.5 0 0 0 19 17.5L19 19A1.5 1.5 0 0 1 17.5 20.5L5.5 20.5A1.5 1.5 0 0 1 4 19L4 17.5A2.5 2.5 0 0 0 4 12.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M6 6.5L6 5A1.5 1.5 0 0 1 7.5 3.5L19.5 3.5A1.5 1.5 0 0 1 21 5L21 14.5A1.5 1.5 0 0 1 19.5 16L19 16"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M18.72 5.28C19.42 5.99 19.07 7.05 18.01 8.11L14.83 11.29L16.95 19.78L15.54 21.19L11.65 14.47L8.82 17.3L9.17 20.49L8.11 21.55L5.99 18.01L2.45 15.89L3.51 14.83L6.7 15.18L9.53 12.35L2.81 8.46L4.22 7.05L12.71 9.17L15.89 5.99C16.95 4.93 18.01 4.58 18.72 5.28Z"/></g>',
} satisfies IconDrawing;

export default icon;
