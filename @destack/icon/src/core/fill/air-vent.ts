import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled air-vent core icon. */
const icon = {
    body: '<mask id="cut-air-vent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 8L18 8" stroke="#000"/></mask><g mask="url(#cut-air-vent)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 10A1.5 1.5 0 0 1 20 11.5L4 11.5A1.5 1.5 0 0 1 2.5 10L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 14.5C7 16 9 17.5 8 19"/><path vector-effect="non-scaling-stroke" d="M12 14.5C11 16 13 17.5 12 19"/><path vector-effect="non-scaling-stroke" d="M16 14.5C15 16 17 17.5 16 19"/>',
} satisfies IconDrawing;

export default icon;
