import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled violin core icon. */
const icon = {
    body: '<mask id="cut-violin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.77 14.32L6.32 16.05M10.45 16.57L9 18.3" stroke="#000"/></mask><g mask="url(#cut-violin)"><path vector-effect="non-scaling-stroke" d="M13.29 10.47C11.75 9.18 9.96 8.98 9 10.13C8.19 11.09 8.48 12.31 8 12.88C7.51 13.46 5.66 12.55 4.21 14.28C2.93 15.81 3.66 18.05 5.57 19.66C7.49 21.27 9.82 21.6 11.11 20.06C12.55 18.34 11.34 16.67 11.83 16.1C12.31 15.52 13.56 15.59 14.36 14.63C15.32 13.48 14.82 11.75 13.29 10.47Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M13.29 10.47L17.46 5.49M15.22 6.22L17.14 7.82"/>',
} satisfies IconDrawing;

export default icon;
