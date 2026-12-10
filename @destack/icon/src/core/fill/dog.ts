import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dog core icon. */
const icon = {
    body: '<mask id="cut-dog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 18.25C10.6 18.75 11.3 19 12 19C12.7 19 13.4 18.75 14 18.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.4 11.5A0.9 0.9 0 1 1 8.6 11.5A0.9 0.9 0 1 1 10.4 11.5ZM15.4 11.5A0.9 0.9 0 1 1 13.6 11.5A0.9 0.9 0 1 1 15.4 11.5ZM10.75 15L13.25 15L12 16.5L10.75 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-dog)"><path vector-effect="non-scaling-stroke" d="M8 5.5L16 5.5A3 3 0 0 1 19 8.5L19 14A7 7 0 0 1 5 14L5 8.5A3 3 0 0 1 8 5.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 5.5L3.5 7L2.5 13.5L5 14"/><path vector-effect="non-scaling-stroke" d="M16 5.5L20.5 7L21.5 13.5L19 14"/>',
} satisfies IconDrawing;

export default icon;
