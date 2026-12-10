import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monitor-stop core icon. */
const icon = {
    body: '<mask id="cut-monitor-stop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z"/></g></g></mask><g mask="url(#cut-monitor-stop)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/></g>',
} satisfies IconDrawing;

export default icon;
