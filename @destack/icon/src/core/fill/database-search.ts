import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled database-search core icon. */
const icon = {
    body: '<mask id="cut-database-search" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-database-search)"><path vector-effect="non-scaling-stroke" d="M20 6C20 7.66 16.42 9 12 9C7.58 9 4 7.66 4 6C4 4.34 7.58 3 12 3C16.42 3 20 4.34 20 6Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4 6L4 18C4 19.66 7.58 21 12 21C16.42 21 20 19.66 20 18L20 6M4 12C4 13.66 7.58 15 12 15C16.42 15 20 13.66 20 12"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
