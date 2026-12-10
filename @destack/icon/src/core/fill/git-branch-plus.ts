import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled git-branch-plus core icon. */
const icon = {
    body: '<mask id="cut-git-branch-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-git-branch-plus)"><path vector-effect="non-scaling-stroke" d="M8.5 5A2.5 2.5 0 1 1 3.5 5A2.5 2.5 0 1 1 8.5 5ZM8.5 19A2.5 2.5 0 1 1 3.5 19A2.5 2.5 0 1 1 8.5 19ZM20.5 6A2.5 2.5 0 1 1 15.5 6A2.5 2.5 0 1 1 20.5 6Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M6 7.5L6 16.5M18 8.5C18 13.5 14 16.5 8.25 17.25"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
