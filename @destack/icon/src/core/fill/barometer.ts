import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled barometer core icon. */
const icon = {
    body: '<mask id="cut-barometer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 12L15.5 8M12 5.5L12 6.5M6.5 12L7.5 12M17.5 12L16.5 12M7.75 7.75L8.45 8.45M16.25 7.75L15.55 8.45M9 17L15 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.25 12A1.25 1.25 0 1 1 10.75 12A1.25 1.25 0 1 1 13.25 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-barometer)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
