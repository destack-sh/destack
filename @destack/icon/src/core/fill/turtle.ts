import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled turtle core icon. */
const icon = {
    body: '<mask id="cut-turtle" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 15.5L8.75 11.5L12.25 11.5L13.5 15.5M8.75 11.5L7.25 9.75M12.25 11.5L13.75 9.75" stroke="#000"/></mask><g mask="url(#cut-turtle)"><path vector-effect="non-scaling-stroke" d="M3 15.5A7.5 7 0 0 1 18 15.5L3 15.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 15.5L5.5 18L8 18L8 15.5M13 15.5L13 18L15.5 18L15.5 15.5M2.5 15.5L18.5 15.5"/><path vector-effect="non-scaling-stroke" d="M18 14C18.25 12.25 19.25 11.25 20.25 11.25C21.25 11.25 22 12 22 13C22 14 21 15.5 18 15.5"/><path vector-effect="non-scaling-stroke" d="M20.9 12.75A0.65 0.65 0 1 1 19.6 12.75A0.65 0.65 0 1 1 20.9 12.75Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
