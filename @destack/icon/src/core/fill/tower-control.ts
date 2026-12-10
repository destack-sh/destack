import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tower-control core icon. */
const icon = {
    body: '<mask id="cut-tower-control" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 6L10.5 11M14 6L13.5 11" stroke="#000"/></mask><g mask="url(#cut-tower-control)"><path vector-effect="non-scaling-stroke" d="M5 6L19 6L17 11L7 11L5 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 3L12 6"/><path vector-effect="non-scaling-stroke" d="M9 11L8 21.5M15 11L16 21.5"/><path vector-effect="non-scaling-stroke" d="M5.5 21.5L18.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
