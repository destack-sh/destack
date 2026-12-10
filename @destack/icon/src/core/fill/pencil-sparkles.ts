import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pencil-sparkles core icon. */
const icon = {
    body: '<mask id="cut-pencil-sparkles" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pencil-sparkles)"><mask id="cut-pencil" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.12 6.34L17.66 9.88" stroke="#000"/></mask><g mask="url(#cut-pencil)"><path vector-effect="non-scaling-stroke" d="M16.6 3.87L20.13 7.4L10.23 17.3L5.64 18.36L6.7 13.77L16.6 3.87Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3C12.9 8.6 15.4 11.1 21 12C15.4 12.9 12.9 15.4 12 21C11.1 15.4 8.6 12.9 3 12C8.6 11.1 11.1 8.6 12 3Z"/></g>',
} satisfies IconDrawing;

export default icon;
