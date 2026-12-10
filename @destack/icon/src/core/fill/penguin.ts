import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled penguin core icon. */
const icon = {
    body: '<mask id="cut-penguin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 8.5C9.5 9.5 9 10 9 11.5L9 15C9 17 10.25 18.5 12 18.5C13.75 18.5 15 17 15 15L15 11.5C15 10 14.5 9.5 14.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.95 6.25A0.7 0.7 0 1 1 9.55 6.25A0.7 0.7 0 1 1 10.95 6.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.45 6.25A0.7 0.7 0 1 1 13.05 6.25A0.7 0.7 0 1 1 14.45 6.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11 8L13 8L12 9.25L11 8Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 20.5L7.5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 20.5L16.5 20.5" stroke="#000"/></mask><g mask="url(#cut-penguin)"><path vector-effect="non-scaling-stroke" d="M12 2.5C15.5 2.5 17.5 5.5 17.5 10L17.5 15C17.5 18.5 15 20.5 12 20.5C9 20.5 6.5 18.5 6.5 15L6.5 10C6.5 5.5 8.5 2.5 12 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 13L4 15.5"/><path vector-effect="non-scaling-stroke" d="M17.5 13L20 15.5"/>',
} satisfies IconDrawing;

export default icon;
