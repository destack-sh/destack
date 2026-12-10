import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled screwdriver core icon. */
const icon = {
    body: '<mask id="cut-screwdriver" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.42 6.17L13.94 8.64M17.83 7.58L15.36 10.06" stroke="#000"/></mask><g mask="url(#cut-screwdriver)"><path vector-effect="non-scaling-stroke" d="M17.3 3.87L20.13 6.7A1 1 45 0 1 20.13 8.11L15.54 12.71A2 2 45 0 1 12.71 12.71L11.29 11.29A2 2 45 0 1 11.29 8.46L15.89 3.87A1 1 45 0 1 17.3 3.87Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 12L7.05 16.95"/><path vector-effect="non-scaling-stroke" d="M6.34 16.24L7.76 17.66L6.7 18.72L5.28 18.72L5.28 17.3L6.34 16.24Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
