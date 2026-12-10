import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled soccer-ball core icon. */
const icon = {
    body: '<mask id="cut-soccer-ball" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8.5L15.33 10.92L14.06 14.83L9.94 14.83L8.67 10.92L12 8.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8.5L12 3.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.33 10.92L20.08 9.37" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.06 14.83L17 18.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.94 14.83L7 18.88" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.67 10.92L3.92 9.37" stroke="#000"/></mask><g mask="url(#cut-soccer-ball)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
