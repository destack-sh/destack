import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-bookmark core icon. */
const icon = {
    body: '<mask id="cut-folder-bookmark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 13.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 3.5L17 3.5L17 20.5L12 16.5L7 20.5L7 3.5Z"/></g></g></mask><g mask="url(#cut-folder-bookmark)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
