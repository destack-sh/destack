import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled traffic-light core icon. */
const icon = {
    body: '<mask id="cut-traffic-light" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.6 6.25A1.6 1.6 0 1 1 10.4 6.25A1.6 1.6 0 1 1 13.6 6.25L13.6 6.25ZM13.6 10.5A1.6 1.6 0 1 1 10.4 10.5A1.6 1.6 0 1 1 13.6 10.5L13.6 10.5ZM13.6 14.75A1.6 1.6 0 1 1 10.4 14.75A1.6 1.6 0 1 1 13.6 14.75L13.6 14.75Z" stroke="#000"/></mask><g mask="url(#cut-traffic-light)"><path vector-effect="non-scaling-stroke" d="M9 2.5L15 2.5A1.5 1.5 0 0 1 16.5 4L16.5 17A1.5 1.5 0 0 1 15 18.5L9 18.5A1.5 1.5 0 0 1 7.5 17L7.5 4A1.5 1.5 0 0 1 9 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7.5 5L5 5L7.5 8M16.5 5L19 5L16.5 8M12 18.5L12 21.5"/>',
} satisfies IconDrawing;

export default icon;
