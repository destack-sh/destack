import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shopping-basket core icon. */
const icon = {
    body: '<mask id="cut-shopping-basket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 13L9 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 13L12 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 13L15 17" stroke="#000"/></mask><g mask="url(#cut-shopping-basket)"><path vector-effect="non-scaling-stroke" d="M2.5 9.5L21.5 9.5L19.5 20.5L4.5 20.5L2.5 9.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 9.5A5 5 0 0 1 17 9.5"/>',
} satisfies IconDrawing;

export default icon;
