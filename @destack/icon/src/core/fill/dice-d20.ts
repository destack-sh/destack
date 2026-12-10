import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dice-d20 core icon. */
const icon = {
    body: '<mask id="cut-dice-d20" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7L17 15.5L7 15.5L12 7Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 7L3.75 7.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 7L20.25 7.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 15.5L3.75 16.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17 15.5L20.25 16.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 15.5L12 21.5L17 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 7" stroke="#000"/></mask><g mask="url(#cut-dice-d20)"><path vector-effect="non-scaling-stroke" d="M12 2.5L20.25 7.25L20.25 16.75L12 21.5L3.75 16.75L3.75 7.25L12 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
