import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hedgehog core icon. */
const icon = {
    body: '<mask id="cut-hedgehog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.95 14.5A0.7 0.7 0 1 1 16.55 14.5A0.7 0.7 0 1 1 17.95 14.5ZM21.25 15.5A0.6 0.6 0 1 1 20.05 15.5A0.6 0.6 0 1 1 21.25 15.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-hedgehog)"><path vector-effect="non-scaling-stroke" d="M3.5 15.5L1.97 13L3.98 11.72L3.66 9.37L6.02 9.06L6.73 6.8L8.99 7.51L10.6 5.76L12.35 7.37L14.54 6.45L15.45 8.65L17.82 8.75L17.71 11.12L19 13.5L21 15.5L18.25 17.5L5 17.5A1.5 1.5 0 0 1 3.5 16L3.5 15.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 17.5L7 19.5M14 17.5L14 19.5"/>',
} satisfies IconDrawing;

export default icon;
