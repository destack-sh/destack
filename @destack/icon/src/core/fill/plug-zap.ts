import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled plug-zap core icon. */
const icon = {
    body: '<mask id="cut-plug-zap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-plug-zap)"><path vector-effect="non-scaling-stroke" d="M7 7L17 7L17 10.5A5 5 0 0 1 7 10.5L7 7Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 2.5L9.5 7M14.5 2.5L14.5 7"/><path vector-effect="non-scaling-stroke" d="M12 15.5L12 18A3.5 3.5 0 0 0 15.5 21.5L17.5 21.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M13.5 2.5L4.5 13.5L11.5 13.5L10.5 21.5L19.5 10.5L12.5 10.5L13.5 2.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
