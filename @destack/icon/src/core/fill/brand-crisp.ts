import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-crisp core icon. */
const icon = {
    body: '<mask id="cut-brand-crisp" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 11.75C10.5 13.5 13.5 13.5 15 11.75" stroke="#000"/></mask><g mask="url(#cut-brand-crisp)"><path vector-effect="non-scaling-stroke" d="M12 4.5C16.5 4.5 20 7.25 20 11.25C20 15.25 16.5 18 12 18C11 18 10 17.85 9 17.6L4.5 19.5L5.75 16C4.5 14.75 4 13.25 4 11.25C4 7.25 7.5 4.5 12 4.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
