import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ham core icon. */
const icon = {
    body: '<mask id="cut-ham" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.44 12.9A1 3 330 1 0 7.44 18.1A1 3 330 1 0 4.44 12.9Z" stroke="#000"/></mask><g mask="url(#cut-ham)"><path vector-effect="non-scaling-stroke" d="M2.94 10.3C6.15 7.87 9.93 7.42 14.21 7.83L16.01 7.95L17.51 10.55L16.71 12.17C14.93 16.08 12.65 19.13 8.94 20.7" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M2.94 10.3A2.5 6 330 1 0 8.94 20.7A2.5 6 330 1 0 2.94 10.3Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M16.76 9.25L18.28 8.38"/><path vector-effect="non-scaling-stroke" d="M19.73 6.38A1 1 330 1 1 18 7.38A1 1 330 1 1 19.73 6.38Z"/><path vector-effect="non-scaling-stroke" d="M20.73 8.12A1 1 330 1 1 19 9.12A1 1 330 1 1 20.73 8.12Z"/>',
} satisfies IconDrawing;

export default icon;
