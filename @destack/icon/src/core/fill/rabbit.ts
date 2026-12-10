import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rabbit core icon. */
const icon = {
    body: '<mask id="cut-rabbit" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.6 14.25A0.85 0.85 0 1 1 8.9 14.25A0.85 0.85 0 1 1 10.6 14.25ZM15.1 14.25A0.85 0.85 0 1 1 13.4 14.25A0.85 0.85 0 1 1 15.1 14.25ZM11 16.25L13 16.25L12 17.25L11 16.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-rabbit)"><path vector-effect="non-scaling-stroke" d="M18 15A6 5.5 0 1 1 6 15A6 5.5 0 1 1 18 15Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.5 10.25C7.5 7 7.75 3 9.5 3C11.25 3 11.5 7 10.75 9.75M15.5 10.25C16.5 7 16.25 3 14.5 3C12.75 3 12.5 7 13.25 9.75" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
