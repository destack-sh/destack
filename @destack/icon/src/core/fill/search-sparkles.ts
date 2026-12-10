import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled search-sparkles core icon. */
const icon = {
    body: '<mask id="cut-search-sparkles" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-search-sparkles)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3C12.9 8.6 15.4 11.1 21 12C15.4 12.9 12.9 15.4 12 21C11.1 15.4 8.6 12.9 3 12C8.6 11.1 11.1 8.6 12 3Z"/></g>',
} satisfies IconDrawing;

export default icon;
