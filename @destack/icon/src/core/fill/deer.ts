import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled deer core icon. */
const icon = {
    body: '<mask id="cut-deer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.2 12A0.7 0.7 0 1 1 9.8 12A0.7 0.7 0 1 1 11.2 12Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.2 12A0.7 0.7 0 1 1 12.8 12A0.7 0.7 0 1 1 14.2 12Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.75 17A0.75 0.75 0 1 1 11.25 17A0.75 0.75 0 1 1 12.75 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-deer)"><path vector-effect="non-scaling-stroke" d="M9 9.5L15 9.5L14 16.75A2 2 0 0 1 10 16.75L9 9.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 10L5.5 9.25C5.9 10.85 7.4 11.55 9 11.1M15 10L18.5 9.25C18.1 10.85 16.6 11.55 15 11.1"/><path vector-effect="non-scaling-stroke" d="M10 9.25L7.75 3.5M8.75 6L5.75 5.5M14 9.25L16.25 3.5M15.25 6L18.25 5.5"/>',
} satisfies IconDrawing;

export default icon;
