import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled clipboard-clock core icon. */
const icon = {
    body: '<mask id="cut-clipboard-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 6.75L12 12L15.25 13.88"/><path vector-effect="non-scaling-stroke" d="M12.6 4.85A0.6 0.6 0 1 1 11.4 4.85A0.6 0.6 0 1 1 12.6 4.85ZM12.6 19.15A0.6 0.6 0 1 1 11.4 19.15A0.6 0.6 0 1 1 12.6 19.15ZM19.75 12A0.6 0.6 0 1 1 18.55 12A0.6 0.6 0 1 1 19.75 12ZM5.45 12A0.6 0.6 0 1 1 4.25 12A0.6 0.6 0 1 1 5.45 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-clipboard-clock)"><path vector-effect="non-scaling-stroke" d="M8.5 4.5L6 4.5A1.5 1.5 0 0 0 4.5 6L4.5 20A1.5 1.5 0 0 0 6 21.5L18 21.5A1.5 1.5 0 0 0 19.5 20L19.5 6A1.5 1.5 0 0 0 18 4.5L15.5 4.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 2.5L14.5 2.5A1 1 0 0 1 15.5 3.5L15.5 5.5A1 1 0 0 1 14.5 6.5L9.5 6.5A1 1 0 0 1 8.5 5.5L8.5 3.5A1 1 0 0 1 9.5 2.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
