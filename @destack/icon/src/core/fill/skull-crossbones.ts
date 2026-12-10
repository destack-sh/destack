import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled skull-crossbones core icon. */
const icon = {
    body: '<mask id="cut-skull-crossbones" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.4 7.6A1.2 1.2 0 1 1 9 7.6A1.2 1.2 0 1 1 11.4 7.6Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 7.6A1.2 1.2 0 1 1 12.6 7.6A1.2 1.2 0 1 1 15 7.6Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-skull-crossbones)"><path vector-effect="non-scaling-stroke" d="M9.9 13.9L9.9 12.1L8.7 12.1A1.2 1.2 0 0 1 7.5 10.9L7.5 7.3A4.5 4.5 0 0 1 16.5 7.3L16.5 10.9A1.2 1.2 0 0 1 15.3 12.1L14.1 12.1L14.1 13.9L9.9 13.9Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 13.9L12 12.7"/><path vector-effect="non-scaling-stroke" d="M5.25 15L18.75 20M18.75 15L5.25 20"/><path vector-effect="non-scaling-stroke" d="M5.35 14.5A1.1 1.1 0 1 1 3.15 14.5A1.1 1.1 0 1 1 5.35 14.5Z"/><path vector-effect="non-scaling-stroke" d="M20.85 14.5A1.1 1.1 0 1 1 18.65 14.5A1.1 1.1 0 1 1 20.85 14.5Z"/><path vector-effect="non-scaling-stroke" d="M5.35 20.5A1.1 1.1 0 1 1 3.15 20.5A1.1 1.1 0 1 1 5.35 20.5Z"/><path vector-effect="non-scaling-stroke" d="M20.85 20.5A1.1 1.1 0 1 1 18.65 20.5A1.1 1.1 0 1 1 20.85 20.5Z"/>',
} satisfies IconDrawing;

export default icon;
