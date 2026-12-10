import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled key-round core icon. */
const icon = {
    body: '<mask id="cut-key-round" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.3 8.82A1.5 1.5 45 1 1 15.18 6.7A1.5 1.5 45 1 1 17.3 8.82Z" stroke="#000"/></mask><g mask="url(#cut-key-round)"><path vector-effect="non-scaling-stroke" d="M11.46 10.42A5 5 45 1 1 13.58 12.54L11.29 14.83L13.06 16.6L11.65 18.01L9.88 16.24L8.82 17.3L10.59 19.07L9.17 20.49L7.4 18.72L6.34 19.78L4.22 17.66L11.46 10.42Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
