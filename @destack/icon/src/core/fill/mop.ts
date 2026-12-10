import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mop core icon. */
const icon = {
    body: '<mask id="cut-mop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.23 13.29L7.48 16.32M12.27 15.04L10.52 18.07" stroke="#000"/></mask><g mask="url(#cut-mop)"><path vector-effect="non-scaling-stroke" d="M9.72 8.95L15.78 12.45A1 1 30 0 1 16.15 13.82L15.65 14.68L7.85 10.18L8.35 9.32A1 1 30 0 1 9.72 8.95Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M7.85 10.18L15.65 14.68L12.89 21.46C11.74 21.95 10.87 21.45 10.72 20.21C9.57 20.7 8.71 20.2 8.56 18.96C7.41 19.45 6.54 18.95 6.39 17.71C5.24 18.2 4.38 17.7 4.23 16.46L7.85 10.18Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17.25 2.91L12.75 10.7"/>',
} satisfies IconDrawing;

export default icon;
