import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cartridge core icon. */
const icon = {
    body: '<mask id="cut-cartridge" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 3.5L7 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 3.5L10 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 3.5L14 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17 3.5L17 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.75 9.5L16.25 9.5A0.75 0.75 0 0 1 17 10.25L17 16.25A0.75 0.75 0 0 1 16.25 17L7.75 17A0.75 0.75 0 0 1 7 16.25L7 10.25A0.75 0.75 0 0 1 7.75 9.5Z" stroke="#000"/></mask><g mask="url(#cut-cartridge)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5L20 19A1.5 1.5 0 0 1 18.5 20.5L5.5 20.5A1.5 1.5 0 0 1 4 19L4 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
