import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shield-code core icon. */
const icon = {
    body: '<mask id="cut-shield-code" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 11.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 6.5L3 12L8.5 17.5M15.5 6.5L21 12L15.5 17.5"/></g></g></mask><g mask="url(#cut-shield-code)"><path vector-effect="non-scaling-stroke" d="M12 3.25L5 6L5 11.5C5 15.75 8 19 12 20.5C16 19 19 15.75 19 11.5L19 6L12 3.25Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
