import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-signal core icon. */
const icon = {
    body: '<mask id="cut-file-signal" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 17.5"/><path vector-effect="non-scaling-stroke" d="M7.75 20.5L7.75 14"/><path vector-effect="non-scaling-stroke" d="M12 20.5L12 10.5"/><path vector-effect="non-scaling-stroke" d="M16.25 20.5L16.25 7"/><path vector-effect="non-scaling-stroke" d="M20.5 20.5L20.5 3.5"/></g></g></mask><g mask="url(#cut-file-signal)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
