import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pencil-line core icon. */
const icon = {
    body: '<mask id="cut-pencil-line" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.12 6.34L17.66 9.88" stroke="#000"/></mask><g mask="url(#cut-pencil-line)"><path vector-effect="non-scaling-stroke" d="M16.6 3.87L20.13 7.4L10.23 17.3L5.64 18.36L6.7 13.77L16.6 3.87Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M13 21L21 21"/>',
} satisfies IconDrawing;

export default icon;
