import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled thermometer-high core icon. */
const icon = {
    body: '<mask id="cut-thermometer-high" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.5L12 15.25" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 17.5A1.75 1.75 0 1 1 10.25 17.5A1.75 1.75 0 1 1 13.75 17.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.5L12 15" stroke="#000"/></mask><g mask="url(#cut-thermometer-high)"><path vector-effect="non-scaling-stroke" d="M13.98 14.37L13.98 4.23A1.98 1.98 0 0 0 10.02 4.23L10.02 14.37A3.95 3.95 0 1 0 13.98 14.37L13.98 14.37Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M17 5.5L19.5 5.5"/><path vector-effect="non-scaling-stroke" d="M17 8.5L19.5 8.5"/>',
} satisfies IconDrawing;

export default icon;
