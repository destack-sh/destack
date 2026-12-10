import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled microwave core icon. */
const icon = {
    body: '<mask id="cut-microwave" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 8L15 8L15 15L5.5 15L5.5 8Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 5L17.5 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M19.5 8.25L19.5 8.75M19.5 11L19.5 11.5" stroke="#000"/></mask><g mask="url(#cut-microwave)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 16.5A1.5 1.5 0 0 1 20 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5 18L5 19.5M19 18L19 19.5"/>',
} satisfies IconDrawing;

export default icon;
