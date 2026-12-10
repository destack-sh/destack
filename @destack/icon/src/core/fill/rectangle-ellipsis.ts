import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rectangle-ellipsis core icon. */
const icon = {
    body: '<mask id="cut-rectangle-ellipsis" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.1 12A1.1 1.1 0 1 1 6.9 12A1.1 1.1 0 1 1 9.1 12ZM13.1 12A1.1 1.1 0 1 1 10.9 12A1.1 1.1 0 1 1 13.1 12L13.1 12ZM17.1 12A1.1 1.1 0 1 1 14.9 12A1.1 1.1 0 1 1 17.1 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-rectangle-ellipsis)"><path vector-effect="non-scaling-stroke" d="M4 6L20 6A1.5 1.5 0 0 1 21.5 7.5L21.5 16.5A1.5 1.5 0 0 1 20 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
