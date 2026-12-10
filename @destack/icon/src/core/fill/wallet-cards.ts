import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wallet-cards core icon. */
const icon = {
    body: '<mask id="cut-wallet-cards" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3 12.5L21 12.5" stroke="#000"/></mask><g mask="url(#cut-wallet-cards)"><path vector-effect="non-scaling-stroke" d="M19 7L19 5.5A1.5 1.5 0 0 0 17.5 4L5 4A2 2 0 0 0 5 8L19.5 8A1.5 1.5 0 0 1 21 9.5L21 19A1.5 1.5 0 0 1 19.5 20.5L5 20.5A2 2 0 0 1 3 18.5L3 6" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
