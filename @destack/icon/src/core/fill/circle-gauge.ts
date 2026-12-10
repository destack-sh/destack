import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-gauge core icon. */
const icon = {
    body: '<mask id="cut-circle-gauge" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.15 18A8.5 8.5 0 1 1 19.85 18M12 14L15.5 9.5"/></g><path vector-effect="non-scaling-stroke" d="M13.1 13.1a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-circle-gauge)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
