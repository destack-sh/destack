import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled playing-card core icon. */
const icon = {
    body: '<mask id="cut-playing-card" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8C10.75 9.75 9 10.6 9 12.1A1.45 1.45 0 0 0 12 12.4A1.45 1.45 0 0 0 15 12.1C15 10.6 13.25 9.75 12 8Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12.5L12 15" stroke="#000"/></mask><g mask="url(#cut-playing-card)"><path vector-effect="non-scaling-stroke" d="M6.5 2.5L17.5 2.5A1.5 1.5 0 0 1 19 4L19 20A1.5 1.5 0 0 1 17.5 21.5L6.5 21.5A1.5 1.5 0 0 1 5 20L5 4A1.5 1.5 0 0 1 6.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
