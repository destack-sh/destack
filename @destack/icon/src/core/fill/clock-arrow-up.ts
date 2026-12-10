import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled clock-arrow-up core icon. */
const icon = {
    body: '<mask id="cut-clock-arrow-up" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.5L12 12L15 13.5" stroke="#000"/></mask><g mask="url(#cut-clock-arrow-up)"><path vector-effect="non-scaling-stroke" d="M12 20.5A8.5 8.5 0 1 1 20.5 12" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M18 21.5L18 15.5M15 18.5L18 15.5L21 18.5"/>',
} satisfies IconDrawing;

export default icon;
