import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled x-ray core icon. */
const icon = {
    body: '<mask id="cut-x-ray" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.5L12 17.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9C10.5 8 8.5 8 7 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9C13.5 8 15.5 8 17 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12C10.5 11 8.5 11 7 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12C13.5 11 15.5 11 17 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 15C10.5 14 8.5 14 7.5 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 15C13.5 14 15.5 14 16.5 15" stroke="#000"/></mask><g mask="url(#cut-x-ray)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
