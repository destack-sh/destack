import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled qr-code core icon. */
const icon = {
    body: '<mask id="cut-qr-code" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 5.5L7.5 5.5L7.5 7.5L5.5 7.5L5.5 5.5ZM16.5 5.5L18.5 5.5L18.5 7.5L16.5 7.5L16.5 5.5ZM5.5 16.5L7.5 16.5L7.5 18.5L5.5 18.5L5.5 16.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-qr-code)"><path vector-effect="non-scaling-stroke" d="M4 3L9 3A1 1 0 0 1 10 4L10 9A1 1 0 0 1 9 10L4 10A1 1 0 0 1 3 9L3 4A1 1 0 0 1 4 3ZM15 3L20 3A1 1 0 0 1 21 4L21 9A1 1 0 0 1 20 10L15 10A1 1 0 0 1 14 9L14 4A1 1 0 0 1 15 3ZM4 14L9 14A1 1 0 0 1 10 15L10 20A1 1 0 0 1 9 21L4 21A1 1 0 0 1 3 20L3 15A1 1 0 0 1 4 14Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14 14L16.5 14L16.5 16.5L14 16.5L14 14ZM18.5 14L21 14L21 16.5L18.5 16.5L18.5 14ZM14 18.5L16.5 18.5L16.5 21L14 21L14 18.5ZM18.5 18.5L21 18.5L21 21L18.5 21L18.5 18.5Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
