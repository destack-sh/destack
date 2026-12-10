import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled elevator core icon. */
const icon = {
    body: '<mask id="cut-elevator" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 20.5L7 10L17 10L17 20.5M12 10L12 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 7.5L9.5 5.75L11 7.5L8 7.5ZM13 5.75L14.5 7.5L16 5.75L13 5.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-elevator)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 20.5L3.5 20.5L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
