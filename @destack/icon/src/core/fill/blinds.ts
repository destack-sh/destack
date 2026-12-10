import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled blinds core icon. */
const icon = {
    body: '<mask id="cut-blinds" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 7.5L19 7.5M5 11.5L19 11.5" stroke="#000"/></mask><g mask="url(#cut-blinds)"><path vector-effect="non-scaling-stroke" d="M5 3.5L5 15.5L19 15.5L19 3.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 3.5L20.5 3.5"/><path vector-effect="non-scaling-stroke" d="M16.5 15.5L16.5 18.5"/><path vector-effect="non-scaling-stroke" d="M17.75 19.75A1.25 1.25 0 1 1 15.25 19.75A1.25 1.25 0 1 1 17.75 19.75Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
