import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wallet-check core icon. */
const icon = {
    body: '<mask id="cut-wallet-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-wallet-check)"><mask id="cut-wallet" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M21 12.5L17.5 12.5A2 2 0 0 0 17.5 16.5L21 16.5" stroke="#000"/></mask><g mask="url(#cut-wallet)"><path vector-effect="non-scaling-stroke" d="M19 9L19 6.5A1.5 1.5 0 0 0 17.5 5L5 5A2.5 2.5 0 0 0 5 10L19.5 10A1.5 1.5 0 0 1 21 11.5L21 18.5A1.5 1.5 0 0 1 19.5 20L5 20A2.5 2.5 0 0 1 2.5 17.5L2.5 7.5" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
