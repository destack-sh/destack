import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled iv-bag core icon. */
const icon = {
    body: '<mask id="cut-iv-bag" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.5L14 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 12.5L14 12.5" stroke="#000"/></mask><g mask="url(#cut-iv-bag)"><path vector-effect="non-scaling-stroke" d="M7.5 4.5L16.5 4.5A1 1 0 0 1 17.5 5.5L17.5 14.5A4 4 0 0 1 13.5 18.5L10.5 18.5A4 4 0 0 1 6.5 14.5L6.5 5.5A1 1 0 0 1 7.5 4.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 2.5L16 2.5"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 4.5"/><path vector-effect="non-scaling-stroke" d="M12 18.5L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
