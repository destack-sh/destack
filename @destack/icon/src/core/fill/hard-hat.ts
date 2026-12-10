import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hard-hat core icon. */
const icon = {
    body: '<mask id="cut-hard-hat" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 6.5L10 10M14 6.5L14 10" stroke="#000"/></mask><g mask="url(#cut-hard-hat)"><path vector-effect="non-scaling-stroke" d="M4.5 15L4.5 12.5A6 6 0 0 1 10 6.5L10 5.25A0.75 0.75 0 0 1 10.75 4.5L13.25 4.5A0.75 0.75 0 0 1 14 5.25L14 6.5A6 6 0 0 1 19.5 12.5L19.5 15L4.5 15Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M3.5 15L20.5 15A1 1 0 0 1 21.5 16L21.5 18A1 1 0 0 1 20.5 19L3.5 19A1 1 0 0 1 2.5 18L2.5 16A1 1 0 0 1 3.5 15Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
