import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled package-open core icon. */
const icon = {
    body: '<mask id="cut-package-open" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 11.5L12 21" stroke="#000"/></mask><g mask="url(#cut-package-open)"><path vector-effect="non-scaling-stroke" d="M12 11.5L20 7.5L20 16.5L12 21L4 16.5L4 7.5L12 11.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4 7.5L12 3.5L20 7.5"/><path vector-effect="non-scaling-stroke" d="M4 7.5L2.5 10.5L10.5 14.5L12 11.5"/><path vector-effect="non-scaling-stroke" d="M20 7.5L21.5 10.5L13.5 14.5L12 11.5"/>',
} satisfies IconDrawing;

export default icon;
