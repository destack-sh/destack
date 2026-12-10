import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled copy-star core icon. */
const icon = {
    body: '<mask id="cut-copy-star" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(15 15) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L14.35 9.26L20.56 9.72L15.8 13.74L17.29 19.78L12 16.5L6.71 19.78L8.2 13.74L3.44 9.72L9.65 9.26L12 3.5Z"/></g></g></mask><g mask="url(#cut-copy-star)"><path vector-effect="non-scaling-stroke" d="M10.5 9L19.5 9A1.5 1.5 0 0 1 21 10.5L21 19.5A1.5 1.5 0 0 1 19.5 21L10.5 21A1.5 1.5 0 0 1 9 19.5L9 10.5A1.5 1.5 0 0 1 10.5 9Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15 9L15 4A1 1 0 0 0 14 3L4 3A1 1 0 0 0 3 4L3 14A1 1 0 0 0 4 15L9 15"/></g>',
} satisfies IconDrawing;

export default icon;
