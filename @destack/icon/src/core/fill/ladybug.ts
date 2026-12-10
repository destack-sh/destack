import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ladybug core icon. */
const icon = {
    body: '<mask id="cut-ladybug" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.25L12 20.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.1 12A1.1 1.1 0 1 1 7.9 12A1.1 1.1 0 1 1 10.1 12ZM16.1 12A1.1 1.1 0 1 1 13.9 12A1.1 1.1 0 1 1 16.1 12ZM9.75 16.25A1 1 0 1 1 7.75 16.25A1 1 0 1 1 9.75 16.25ZM16.25 16.25A1 1 0 1 1 14.25 16.25A1 1 0 1 1 16.25 16.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-ladybug)"><path vector-effect="non-scaling-stroke" d="M19 14A7 6.75 0 1 1 5 14A7 6.75 0 1 1 19 14Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 8.25A4 3 0 0 1 16 8.25" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 5.5L8 3.5M14.5 5.5L16 3.5M5 12L3 11M19 12L21 11M5.25 16.5L3.25 17.5M18.75 16.5L20.75 17.5"/>',
} satisfies IconDrawing;

export default icon;
