import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled racket core icon. */
const icon = {
    body: '<mask id="cut-racket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.49 5.93L18.24 12.43M18.21 4.6L10.52 13.76M13.47 4.53L19.11 9.26M9.62 9.11L15.26 13.84M15.5 3.53L9 11.28M19.73 7.08L13.23 14.83" stroke="#000"/></mask><g mask="url(#cut-racket)"><path vector-effect="non-scaling-stroke" d="M18.21 4.6C20.54 6.55 20.72 10.19 18.59 12.73C16.47 15.27 12.85 15.71 10.52 13.76C8.2 11.81 8.01 8.17 10.14 5.63C12.27 3.1 15.88 2.65 18.21 4.6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.52 13.76L5.79 19.4"/>',
} satisfies IconDrawing;

export default icon;
