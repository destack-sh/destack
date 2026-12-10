import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled search-alert core icon. */
const icon = {
    body: '<mask id="cut-search-alert" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(10.5 10.5) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L12 14.5"/></g><path vector-effect="non-scaling-stroke" d="M11.6 13.42a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-search-alert)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
