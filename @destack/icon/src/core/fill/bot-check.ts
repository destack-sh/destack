import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bot-check core icon. */
const icon = {
    body: '<mask id="cut-bot-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bot-check)"><mask id="cut-bot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 12.75A1.25 1.25 0 1 1 7.75 12.75A1.25 1.25 0 1 1 10.25 12.75ZM16.25 12.75A1.25 1.25 0 1 1 13.75 12.75A1.25 1.25 0 1 1 16.25 12.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 16.25L14 16.25" stroke="#000"/></mask><g mask="url(#cut-bot)"><path vector-effect="non-scaling-stroke" d="M7 8L17 8A2.5 2.5 0 0 1 19.5 10.5L19.5 17A2.5 2.5 0 0 1 17 19.5L7 19.5A2.5 2.5 0 0 1 4.5 17L4.5 10.5A2.5 2.5 0 0 1 7 8Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 8L12 5.5M2.5 12L2.5 15.5M21.5 12L21.5 15.5"/><path vector-effect="non-scaling-stroke" d="M13.25 4.25A1.25 1.25 0 1 1 10.75 4.25A1.25 1.25 0 1 1 13.25 4.25Z" fill="currentColor" stroke="none"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
