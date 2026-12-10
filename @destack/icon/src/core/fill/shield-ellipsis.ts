import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shield-ellipsis core icon. */
const icon = {
    body: '<mask id="cut-shield-ellipsis" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 11.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7.85 12A1.85 1.85 0 1 1 4.15 12A1.85 1.85 0 1 1 7.85 12ZM13.85 12A1.85 1.85 0 1 1 10.15 12A1.85 1.85 0 1 1 13.85 12L13.85 12ZM19.85 12A1.85 1.85 0 1 1 16.15 12A1.85 1.85 0 1 1 19.85 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-shield-ellipsis)"><path vector-effect="non-scaling-stroke" d="M12 3.25L5 6L5 11.5C5 15.75 8 19 12 20.5C16 19 19 15.75 19 11.5L19 6L12 3.25Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
