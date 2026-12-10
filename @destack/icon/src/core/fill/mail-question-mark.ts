import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mail-question-mark core icon. */
const icon = {
    body: '<mask id="cut-mail-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mail-question-mark)"><mask id="cut-mail" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3 6.5L12 13L21 6.5" stroke="#000"/></mask><g mask="url(#cut-mail)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5A3.5 3.5 0 1 1 13.4 11.7C12.55 12.1 12 12.95 12 13.9L12 14.75"/></g><path vector-effect="non-scaling-stroke" d="M18.85 20.67a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
