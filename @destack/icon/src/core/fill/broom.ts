import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled broom core icon. */
const icon = {
    body: '<mask id="cut-broom" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.96 14.48L4.68 17.61M10.26 16.41L7.75 20.18" stroke="#000"/></mask><g mask="url(#cut-broom)"><path vector-effect="non-scaling-stroke" d="M11.24 9.4L14.69 12.3A0.5 0.5 40 0 1 14.75 13L13.95 13.96A0.5 0.5 40 0 1 13.24 14.02L9.79 11.13A0.5 0.5 40 0 1 9.73 10.42L10.54 9.47A0.5 0.5 40 0 1 11.24 9.4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.41 10.81L2.77 16L9.66 21.79L13.62 14.34L9.41 10.81Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M18.75 3.96L12.96 10.85"/>',
} satisfies IconDrawing;

export default icon;
