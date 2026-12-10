import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled door-closed-cog core icon. */
const icon = {
    body: '<mask id="cut-door-closed-cog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-closed-cog)"><mask id="cut-door-closed" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.75 12.5A1 1 0 1 1 13.75 12.5A1 1 0 1 1 15.75 12.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-closed)"><path vector-effect="non-scaling-stroke" d="M6 20.5L6 5A1.5 1.5 0 0 1 7.5 3.5L16.5 3.5A1.5 1.5 0 0 1 18 5L18 20.5L6 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17.5 12A5.5 5.5 0 1 1 6.5 12A5.5 5.5 0 1 1 17.5 12ZM12 6.5L12 3.5M16.76 9.25L19.36 7.75M16.76 14.75L19.36 16.25M12 17.5L12 20.5M7.24 14.75L4.64 16.25M7.24 9.25L4.64 7.75"/></g>',
} satisfies IconDrawing;

export default icon;
