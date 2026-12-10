import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled phone-check core icon. */
const icon = {
    body: '<mask id="cut-phone-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-phone-check)"><path vector-effect="non-scaling-stroke" d="M8.6 3.5L5.2 3.6C4.1 3.7 3.4 4.6 3.5 5.7C4.2 13.6 10.4 19.8 18.3 20.5C19.4 20.6 20.3 19.9 20.4 18.8L20.5 15.4L16.2 13.5L14 15.7C11.5 14.5 9.6 12.6 8.4 10.1L10.6 7.9L8.6 3.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
