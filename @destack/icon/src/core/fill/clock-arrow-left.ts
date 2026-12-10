import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled clock-arrow-left core icon. */
const icon = {
    body: '<mask id="cut-clock-arrow-left" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-clock-arrow-left)"><mask id="cut-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.75L12 12L15.25 13.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.6 4.85A0.6 0.6 0 1 1 11.4 4.85A0.6 0.6 0 1 1 12.6 4.85ZM12.6 19.15A0.6 0.6 0 1 1 11.4 19.15A0.6 0.6 0 1 1 12.6 19.15ZM19.75 12A0.6 0.6 0 1 1 18.55 12A0.6 0.6 0 1 1 19.75 12ZM5.45 12A0.6 0.6 0 1 1 4.25 12A0.6 0.6 0 1 1 5.45 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-clock)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20 12L5 12M11 18L5 12L11 6"/></g>',
} satisfies IconDrawing;

export default icon;
