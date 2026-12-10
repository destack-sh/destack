import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-arrow-up core icon. */
const icon = {
    body: '<mask id="cut-circle-arrow-up" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20L12 5M6 11L12 5L18 11"/></g></g></mask><g mask="url(#cut-circle-arrow-up)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
