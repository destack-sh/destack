import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tractor core icon. */
const icon = {
    body: '<mask id="cut-tractor" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.4 16A0.9 0.9 0 1 1 6.6 16A0.9 0.9 0 1 1 8.4 16Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 16A4.5 4.5 0 1 1 3 16A4.5 4.5 0 1 1 12 16Z" fill="#000" stroke="#000" stroke-width="4.5"/><path vector-effect="non-scaling-stroke" d="M20.5 17.5A2 2 0 1 1 16.5 17.5A2 2 0 1 1 20.5 17.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-tractor)"><path vector-effect="non-scaling-stroke" d="M11.5 11.5L19 11.5A2 2 0 0 1 21 13.5L21 17.5L20.5 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 16A4.5 4.5 0 1 1 3 16A4.5 4.5 0 1 1 12 16Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M20.5 17.5A2 2 0 1 1 16.5 17.5A2 2 0 1 1 20.5 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 4.5L12 4.5L13.5 11.5"/><path vector-effect="non-scaling-stroke" d="M5 4.5L5 11.5"/><path vector-effect="non-scaling-stroke" d="M12 17.5L16.5 17.5"/><path vector-effect="non-scaling-stroke" d="M17 11.5L17 7"/>',
} satisfies IconDrawing;

export default icon;
