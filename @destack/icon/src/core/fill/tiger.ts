import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tiger core icon. */
const icon = {
    body: '<mask id="cut-tiger" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6L12 8.25M10 6.5L10.5 8M14 6.5L13.5 8M4.75 12.25L7.25 12.25M5.25 15L7.25 15M19.25 12.25L16.75 12.25M18.75 15L16.75 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.85 12A0.85 0.85 0 1 1 8.15 12A0.85 0.85 0 1 1 9.85 12ZM15.85 12A0.85 0.85 0 1 1 14.15 12A0.85 0.85 0 1 1 15.85 12ZM10.75 15.25L13.25 15.25L12 16.75L10.75 15.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 16.75L12 17.75M10.5 18.25C11.25 18.75 11.75 18.5 12 17.75C12.25 18.5 12.75 18.75 13.5 18.25" stroke="#000"/></mask><g mask="url(#cut-tiger)"><path vector-effect="non-scaling-stroke" d="M19.5 13.25A7.5 7.5 0 1 1 4.5 13.25A7.5 7.5 0 1 1 19.5 13.25Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.75 6.49A2.25 2.25 0 1 0 6.04 8.7M17.96 8.7A2.25 2.25 0 1 0 15.25 6.49" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
