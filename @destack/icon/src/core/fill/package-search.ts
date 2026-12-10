import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled package-search core icon. */
const icon = {
    body: '<mask id="cut-package-search" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-package-search)"><mask id="cut-package" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4 7.5L12 12L20 7.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12L12 21" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 5.25L16 9.75" stroke="#000"/></mask><g mask="url(#cut-package)"><path vector-effect="non-scaling-stroke" d="M12 3L20 7.5L20 16.5L12 21L4 16.5L4 7.5L12 3Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
