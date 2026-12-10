import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flower core icon. */
const icon = {
    body: '<mask id="cut-flower" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z" stroke="#000"/></mask><g mask="url(#cut-flower)"><path vector-effect="non-scaling-stroke" d="M15.25 6.75A3.25 3.25 0 1 1 8.75 6.75A3.25 3.25 0 1 1 15.25 6.75ZM20.24 10.38A3.25 3.25 0 1 1 13.74 10.38A3.25 3.25 0 1 1 20.24 10.38ZM18.34 16.25A3.25 3.25 0 1 1 11.84 16.25A3.25 3.25 0 1 1 18.34 16.25ZM12.16 16.25A3.25 3.25 0 1 1 5.66 16.25A3.25 3.25 0 1 1 12.16 16.25ZM10.26 10.38A3.25 3.25 0 1 1 3.76 10.38A3.25 3.25 0 1 1 10.26 10.38Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
