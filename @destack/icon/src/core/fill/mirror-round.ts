import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mirror-round core icon. */
const icon = {
    body: '<mask id="cut-mirror-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 8L11 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 11L13.5 7" stroke="#000"/></mask><g mask="url(#cut-mirror-round)"><path vector-effect="non-scaling-stroke" d="M19 10A7 7 0 1 1 5 10A7 7 0 1 1 19 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 17L12 21.5"/><path vector-effect="non-scaling-stroke" d="M8.5 21.5L15.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
