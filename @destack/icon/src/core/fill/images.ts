import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled images core icon. */
const icon = {
    body: '<mask id="cut-images" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.97 10.94A1.43 1.43 0 1 1 9.09 10.94A1.43 1.43 0 1 1 11.97 10.94ZM6.43 17.5L10.33 13.61L13.61 16.88L15.86 14.63L20.37 19.14" stroke="#000"/></mask><g mask="url(#cut-images)"><path vector-effect="non-scaling-stroke" d="M7.25 6.43L19.55 6.43A1.23 1.23 0 0 1 20.78 7.66L20.78 19.14A1.23 1.23 0 0 1 19.55 20.37L7.25 20.37A1.23 1.23 0 0 1 6.02 19.14L6.02 7.66A1.23 1.23 0 0 1 7.25 6.43Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 17.5L2.5 5A2 2 0 0 1 4.5 3L17.5 3"/>',
} satisfies IconDrawing;

export default icon;
