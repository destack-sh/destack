import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dices core icon. */
const icon = {
    body: '<mask id="cut-dices" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.85 12.75A1.1 1.1 0 1 1 5.65 12.75A1.1 1.1 0 1 1 7.85 12.75ZM10.1 15A1.1 1.1 0 1 1 7.9 15A1.1 1.1 0 1 1 10.1 15ZM12.35 17.25A1.1 1.1 0 1 1 10.15 17.25A1.1 1.1 0 1 1 12.35 17.25L12.35 17.25ZM15.1 6.5A1.1 1.1 0 1 1 12.9 6.5A1.1 1.1 0 1 1 15.1 6.5L15.1 6.5ZM19.1 10.5A1.1 1.1 0 1 1 16.9 10.5A1.1 1.1 0 1 1 19.1 10.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-dices)"><path vector-effect="non-scaling-stroke" d="M6 9.5L12 9.5A2.5 2.5 0 0 1 14.5 12L14.5 18A2.5 2.5 0 0 1 12 20.5L6 20.5A2.5 2.5 0 0 1 3.5 18L3.5 12A2.5 2.5 0 0 1 6 9.5ZM9.5 9.5L9.5 6A2.5 2.5 0 0 1 12 3.5L18 3.5A2.5 2.5 0 0 1 20.5 6L20.5 12A2.5 2.5 0 0 1 18 14.5L14.5 14.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
