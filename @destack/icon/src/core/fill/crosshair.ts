import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled crosshair core icon. */
const icon = {
    body: '<mask id="cut-crosshair" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13 12A1 1 0 1 1 11 12A1 1 0 1 1 13 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-crosshair)"><path vector-effect="non-scaling-stroke" d="M19.5 12A7.5 7.5 0 1 1 4.5 12A7.5 7.5 0 1 1 19.5 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 2.5L12 7.5"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21.5"/><path vector-effect="non-scaling-stroke" d="M2.5 12L7.5 12"/><path vector-effect="non-scaling-stroke" d="M16.5 12L21.5 12"/>',
} satisfies IconDrawing;

export default icon;
