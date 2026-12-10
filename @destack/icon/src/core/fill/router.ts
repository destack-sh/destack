import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled router core icon. */
const icon = {
    body: '<mask id="cut-router" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 16.75L7.5 16.75M10 16.75L11 16.75" stroke="#000"/></mask><g mask="url(#cut-router)"><path vector-effect="non-scaling-stroke" d="M4 13L20 13A1.5 1.5 0 0 1 21.5 14.5L21.5 19A1.5 1.5 0 0 1 20 20.5L4 20.5A1.5 1.5 0 0 1 2.5 19L2.5 14.5A1.5 1.5 0 0 1 4 13Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17 13L17 9M14.5 7A3.5 3.5 0 0 1 19.5 7M12.75 4.75A6 6 0 0 1 21.25 4.75"/>',
} satisfies IconDrawing;

export default icon;
