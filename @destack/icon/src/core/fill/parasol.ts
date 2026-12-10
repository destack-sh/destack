import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled parasol core icon. */
const icon = {
    body: '<mask id="cut-parasol" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 11C7 8.5 8 5 12 3M17 11C17 8.5 16 5 12 3" stroke="#000"/></mask><g mask="url(#cut-parasol)"><path vector-effect="non-scaling-stroke" d="M2.5 11A9.5 8 0 0 1 21.5 11L2.5 11Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 3L12 21.5M9 21.5L15 21.5"/>',
} satisfies IconDrawing;

export default icon;
