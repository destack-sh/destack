import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-ellipsis core icon. */
const icon = {
    body: '<mask id="cut-circle-ellipsis" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.1 12A1.1 1.1 0 1 1 6.9 12A1.1 1.1 0 1 1 9.1 12ZM13.1 12A1.1 1.1 0 1 1 10.9 12A1.1 1.1 0 1 1 13.1 12L13.1 12ZM17.1 12A1.1 1.1 0 1 1 14.9 12A1.1 1.1 0 1 1 17.1 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-circle-ellipsis)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
