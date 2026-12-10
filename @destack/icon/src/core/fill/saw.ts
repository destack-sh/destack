import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled saw core icon. */
const icon = {
    body: '<mask id="cut-saw" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.92 12.94L5.69 12.4L8.11 15.87L7.34 16.41L4.92 12.94Z" stroke="#000"/></mask><g mask="url(#cut-saw)"><path vector-effect="non-scaling-stroke" d="M2.22 11.96L5.69 9.54L10.81 16.85L8.5 18.47A1.41 1.41 325 0 1 6.53 18.12L2.22 11.96Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M6.22 10.31L18.12 5.99L19.2 7.53L19.69 8.22L18.27 8.56L17.82 10.3L16.41 10.64L15.95 12.37L14.54 12.71L14.09 14.44L12.67 14.78L12.22 16.51L10.81 16.85L6.22 10.31Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
