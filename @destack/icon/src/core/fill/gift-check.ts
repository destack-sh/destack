import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled gift-check core icon. */
const icon = {
    body: '<mask id="cut-gift-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-gift-check)"><mask id="cut-gift" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8L12 21" stroke="#000"/></mask><g mask="url(#cut-gift)"><path vector-effect="non-scaling-stroke" d="M4 8L20 8A1 1 0 0 1 21 9L21 11.5A1 1 0 0 1 20 12.5L4 12.5A1 1 0 0 1 3 11.5L3 9A1 1 0 0 1 4 8ZM4.5 12.5L4.5 20A1 1 0 0 0 5.5 21L18.5 21A1 1 0 0 0 19.5 20L19.5 12.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 8C10.5 4 6 3 6 5.5C6 7 8 8 12 8C16 8 18 7 18 5.5C18 3 13.5 4 12 8"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
