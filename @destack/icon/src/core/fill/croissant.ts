import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled croissant core icon. */
const icon = {
    body: '<mask id="cut-croissant" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.02 12.42L7.78 16.41M7.74 6.83L10.29 14.71M16.26 6.83L13.71 14.71M20.98 12.42L16.22 16.41" stroke="#000"/></mask><g mask="url(#cut-croissant)"><path vector-effect="non-scaling-stroke" d="M6.54 19.18L5.79 19.95A4.66 4.66 0 0 1 3.02 12.42A4.24 4.24 0 0 1 7.74 6.83A4.94 4.94 0 0 1 16.26 6.83A4.24 4.24 0 0 1 20.98 12.42A4.66 4.66 0 0 1 18.21 19.95L17.46 19.18A5.52 5.52 0 0 0 6.54 19.18Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
