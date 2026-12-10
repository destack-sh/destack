import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled stone core icon. */
const icon = {
    body: '<mask id="cut-stone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 5.5L12.5 11L20 8.5M12.5 11L11 19.5" stroke="#000"/></mask><g mask="url(#cut-stone)"><path vector-effect="non-scaling-stroke" d="M5.5 19.5C3 19.5 2 17 3 14C4 11 6.5 7 10 5.5C13.5 4 18 5 20 8.5C22 12 21.5 18 18.5 19.5L5.5 19.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
