import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mic-signal core icon. */
const icon = {
    body: '<mask id="cut-mic-signal" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mic-signal)"><path vector-effect="non-scaling-stroke" d="M9 6.5A3 3 0 0 1 15 6.5L15 12A3 3 0 0 1 9 12L9 6.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.5 11.5A6.5 6.5 0 0 0 18.5 11.5M12 18L12 21.5M8.5 21.5L15.5 21.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 17.5"/><path vector-effect="non-scaling-stroke" d="M7.75 20.5L7.75 14"/><path vector-effect="non-scaling-stroke" d="M12 20.5L12 10.5"/><path vector-effect="non-scaling-stroke" d="M16.25 20.5L16.25 7"/><path vector-effect="non-scaling-stroke" d="M20.5 20.5L20.5 3.5"/></g>',
} satisfies IconDrawing;

export default icon;
