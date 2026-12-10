import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shell core icon. */
const icon = {
    body: '<mask id="cut-shell" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 18.5L8 3.75M12 18.5L12 3M12 18.5L16 3.75M12 18.5L4.75 7M12 18.5L19.25 7" stroke="#000"/></mask><g mask="url(#cut-shell)"><path vector-effect="non-scaling-stroke" d="M12 18.5L3.75 9.75A8.75 8.75 0 0 1 20.25 9.75L12 18.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9.5 17.5L8.5 20.5L15.5 20.5L14.5 17.5"/>',
} satisfies IconDrawing;

export default icon;
