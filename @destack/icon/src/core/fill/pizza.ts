import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pizza core icon. */
const icon = {
    body: '<mask id="cut-pizza" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 7.75A11.5 11.5 0 0 1 19 7.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.1 11A1.1 1.1 0 1 1 8.9 11A1.1 1.1 0 1 1 11.1 11L11.1 11ZM15.1 11.5A1.1 1.1 0 1 1 12.9 11.5A1.1 1.1 0 1 1 15.1 11.5L15.1 11.5ZM13.1 15.5A1.1 1.1 0 1 1 10.9 15.5A1.1 1.1 0 1 1 13.1 15.5L13.1 15.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pizza)"><path vector-effect="non-scaling-stroke" d="M12 21.5L3.5 5A14 14 0 0 1 20.5 5L12 21.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
