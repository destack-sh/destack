import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled copy-heart core icon. */
const icon = {
    body: '<mask id="cut-copy-heart" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(15 15) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20.5C12 20.5 3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5A4.25 4.25 0 0 1 20.5 9.25C20.5 15.5 12 20.5 12 20.5Z"/></g></g></mask><g mask="url(#cut-copy-heart)"><path vector-effect="non-scaling-stroke" d="M10.5 9L19.5 9A1.5 1.5 0 0 1 21 10.5L21 19.5A1.5 1.5 0 0 1 19.5 21L10.5 21A1.5 1.5 0 0 1 9 19.5L9 10.5A1.5 1.5 0 0 1 10.5 9Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15 9L15 4A1 1 0 0 0 14 3L4 3A1 1 0 0 0 3 4L3 14A1 1 0 0 0 4 15L9 15"/></g>',
} satisfies IconDrawing;

export default icon;
