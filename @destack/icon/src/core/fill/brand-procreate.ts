import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-procreate core icon. */
const icon = {
    body: '<mask id="cut-brand-procreate" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 16C9.5 16 10.5 15 10.5 13.75C10.5 12.5 11.5 11.75 12.5 11.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.5 11.75L16 8" stroke="#000"/></mask><g mask="url(#cut-brand-procreate)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
