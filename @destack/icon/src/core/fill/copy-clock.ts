import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled copy-clock core icon. */
const icon = {
    body: '<mask id="cut-copy-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(15 15) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 6.75L12 12L15.25 13.88"/><path vector-effect="non-scaling-stroke" d="M12.6 4.85A0.6 0.6 0 1 1 11.4 4.85A0.6 0.6 0 1 1 12.6 4.85ZM12.6 19.15A0.6 0.6 0 1 1 11.4 19.15A0.6 0.6 0 1 1 12.6 19.15ZM19.75 12A0.6 0.6 0 1 1 18.55 12A0.6 0.6 0 1 1 19.75 12ZM5.45 12A0.6 0.6 0 1 1 4.25 12A0.6 0.6 0 1 1 5.45 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-copy-clock)"><path vector-effect="non-scaling-stroke" d="M10.5 9L19.5 9A1.5 1.5 0 0 1 21 10.5L21 19.5A1.5 1.5 0 0 1 19.5 21L10.5 21A1.5 1.5 0 0 1 9 19.5L9 10.5A1.5 1.5 0 0 1 10.5 9Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15 9L15 4A1 1 0 0 0 14 3L4 3A1 1 0 0 0 3 4L3 14A1 1 0 0 0 4 15L9 15"/></g>',
} satisfies IconDrawing;

export default icon;
