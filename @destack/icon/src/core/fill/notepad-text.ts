import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled notepad-text core icon. */
const icon = {
    body: '<mask id="cut-notepad-text" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 10L16 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 13.5L16 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 17L13 17" stroke="#000"/></mask><g mask="url(#cut-notepad-text)"><path vector-effect="non-scaling-stroke" d="M6 4L18 4A1.5 1.5 0 0 1 19.5 5.5L19.5 20A1.5 1.5 0 0 1 18 21.5L6 21.5A1.5 1.5 0 0 1 4.5 20L4.5 5.5A1.5 1.5 0 0 1 6 4Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 2.5L8 5.5"/><path vector-effect="non-scaling-stroke" d="M12 2.5L12 5.5"/><path vector-effect="non-scaling-stroke" d="M16 2.5L16 5.5"/>',
} satisfies IconDrawing;

export default icon;
