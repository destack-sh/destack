import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled users-plus core icon. */
const icon = {
    body: '<mask id="cut-users-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-users-plus)"><path vector-effect="non-scaling-stroke" d="M12.25 8.25A3.25 3.25 0 1 1 5.75 8.25A3.25 3.25 0 1 1 12.25 8.25ZM2.5 20C3.1 16.6 5.7 14.75 9 14.75C12.3 14.75 14.9 16.6 15.5 20" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.5 5.2A3.25 3.25 0 0 1 15.5 11.3M18 14.9C20 15.6 21.2 17.3 21.6 20"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
