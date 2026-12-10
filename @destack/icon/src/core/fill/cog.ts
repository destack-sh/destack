import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cog core icon. */
const icon = {
    body: '<mask id="cut-cog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z" stroke="#000"/></mask><g mask="url(#cut-cog)"><path vector-effect="non-scaling-stroke" d="M18.58 10.48L20.42 10.82L20.42 13.18L18.58 13.52L17.72 15.58L18.79 17.12L17.12 18.79L15.58 17.72L13.52 18.58L13.18 20.42L10.82 20.42L10.48 18.58L8.42 17.72L6.88 18.79L5.21 17.12L6.28 15.58L5.42 13.52L3.58 13.18L3.58 10.82L5.42 10.48L6.28 8.42L5.21 6.88L6.88 5.21L8.42 6.28L10.48 5.42L10.82 3.58L13.18 3.58L13.52 5.42L15.58 6.28L17.12 5.21L18.79 6.88L17.72 8.42L18.58 10.48Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
