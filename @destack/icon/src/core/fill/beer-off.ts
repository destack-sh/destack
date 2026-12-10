import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled beer-off core icon. */
const icon = {
    body: '<mask id="cut-beer-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-beer-off)"><mask id="cut-beer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 11.5L8.5 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 11.5L12 18" stroke="#000"/></mask><g mask="url(#cut-beer)"><path vector-effect="non-scaling-stroke" d="M5 8L15.5 8L15.5 20A1.5 1.5 0 0 1 14 21.5L6.5 21.5A1.5 1.5 0 0 1 5 20L5 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M15.5 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 16A1.5 1.5 0 0 1 18 17.5L15.5 17.5"/><path vector-effect="non-scaling-stroke" d="M5 8A2.5 2.5 0 0 1 7.5 4.5A3 3 0 0 1 12.5 5A2.5 2.5 0 0 1 15.5 8"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
