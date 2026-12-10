import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled server-cog core icon. */
const icon = {
    body: '<mask id="cut-server-cog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-server-cog)"><mask id="cut-server" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.6 7.25A1.1 1.1 0 1 1 5.4 7.25A1.1 1.1 0 1 1 7.6 7.25ZM7.6 16.75A1.1 1.1 0 1 1 5.4 16.75A1.1 1.1 0 1 1 7.6 16.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-server)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 9.5A1.5 1.5 0 0 1 20 11L4 11A1.5 1.5 0 0 1 2.5 9.5L2.5 5A1.5 1.5 0 0 1 4 3.5ZM4 13L20 13A1.5 1.5 0 0 1 21.5 14.5L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 14.5A1.5 1.5 0 0 1 4 13Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17.5 12A5.5 5.5 0 1 1 6.5 12A5.5 5.5 0 1 1 17.5 12ZM12 6.5L12 3.5M16.76 9.25L19.36 7.75M16.76 14.75L19.36 16.25M12 17.5L12 20.5M7.24 14.75L4.64 16.25M7.24 9.25L4.64 7.75"/></g>',
} satisfies IconDrawing;

export default icon;
