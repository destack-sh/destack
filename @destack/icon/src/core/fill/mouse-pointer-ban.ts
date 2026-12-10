import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mouse-pointer-ban core icon. */
const icon = {
    body: '<mask id="cut-mouse-pointer-ban" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mouse-pointer-ban)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L18.5 9.5L12.5 11.5L10 18L4.5 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12.75 12.75L19.25 19.25"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M6 6L18 18"/></g>',
} satisfies IconDrawing;

export default icon;
