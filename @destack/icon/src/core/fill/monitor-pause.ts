import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monitor-pause core icon. */
const icon = {
    body: '<mask id="cut-monitor-pause" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 4.75L9 4.75A1 1 0 0 1 10 5.75L10 18.25A1 1 0 0 1 9 19.25L7 19.25A1 1 0 0 1 6 18.25L6 5.75A1 1 0 0 1 7 4.75ZM15 4.75L17 4.75A1 1 0 0 1 18 5.75L18 18.25A1 1 0 0 1 17 19.25L15 19.25A1 1 0 0 1 14 18.25L14 5.75A1 1 0 0 1 15 4.75Z"/></g></g></mask><g mask="url(#cut-monitor-pause)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/></g>',
} satisfies IconDrawing;

export default icon;
