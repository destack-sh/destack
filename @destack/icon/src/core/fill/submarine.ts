import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled submarine core icon. */
const icon = {
    body: '<mask id="cut-submarine" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.8 15A0.8 0.8 0 1 1 7.2 15A0.8 0.8 0 1 1 8.8 15Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.8 15A0.8 0.8 0 1 1 11.2 15A0.8 0.8 0 1 1 12.8 15Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.8 15A0.8 0.8 0 1 1 15.2 15A0.8 0.8 0 1 1 16.8 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-submarine)"><path vector-effect="non-scaling-stroke" d="M2.5 15C2.5 13 4.5 11.5 7.5 11.5L16.5 11.5C19.5 11.5 21.5 13 21.5 15C21.5 17 19.5 18.5 16.5 18.5L7.5 18.5C4.5 18.5 2.5 17 2.5 15Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 11.5L9.5 8.5L14.5 8.5L14.5 11.5"/><path vector-effect="non-scaling-stroke" d="M12 8.5L12 5L14 5"/>',
} satisfies IconDrawing;

export default icon;
