import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tram-front core icon. */
const icon = {
    body: '<mask id="cut-tram-front" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 7L15.5 7A1 1 0 0 1 16.5 8L16.5 10.5A1 1 0 0 1 15.5 11.5L8.5 11.5A1 1 0 0 1 7.5 10.5L7.5 8A1 1 0 0 1 8.5 7Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.9 14.25A0.9 0.9 0 1 1 8.1 14.25A0.9 0.9 0 1 1 9.9 14.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.9 14.25A0.9 0.9 0 1 1 14.1 14.25A0.9 0.9 0 1 1 15.9 14.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-tram-front)"><path vector-effect="non-scaling-stroke" d="M8 4.5L16 4.5A2.5 2.5 0 0 1 18.5 7L18.5 15A2.5 2.5 0 0 1 16 17.5L8 17.5A2.5 2.5 0 0 1 5.5 15L5.5 7A2.5 2.5 0 0 1 8 4.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 2.5L15.5 2.5M12 2.5L12 4.5"/><path vector-effect="non-scaling-stroke" d="M8.5 17.5L7 21.5M15.5 17.5L17 21.5"/>',
} satisfies IconDrawing;

export default icon;
