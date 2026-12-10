import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled settings core icon. */
const icon = {
    body: '<mask id="cut-settings" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z" stroke="#000"/></mask><g mask="url(#cut-settings)"><path vector-effect="non-scaling-stroke" d="M10.43 5.18L10.55 2.86L13.45 2.86L13.57 5.18L15.71 6.06L17.44 4.52L19.48 6.56L17.94 8.29L18.82 10.43L21.14 10.55L21.14 13.45L18.82 13.57L17.94 15.71L19.48 17.44L17.44 19.48L15.71 17.94L13.57 18.82L13.45 21.14L10.55 21.14L10.43 18.82L8.29 17.94L6.56 19.48L4.52 17.44L6.06 15.71L5.18 13.57L2.86 13.45L2.86 10.55L5.18 10.43L6.06 8.29L4.52 6.56L6.56 4.52L8.29 6.06L10.43 5.18Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
