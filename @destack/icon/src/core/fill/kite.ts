import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled kite core icon. */
const icon = {
    body: '<mask id="cut-kite" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L12.5 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 7L20 8.5" stroke="#000"/></mask><g mask="url(#cut-kite)"><path vector-effect="non-scaling-stroke" d="M14 2.5L20 8.5L12.5 16L7.5 7L14 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12.5 16C11.5 18 9.5 17.5 8 19C6.5 20.5 5 21 3.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
