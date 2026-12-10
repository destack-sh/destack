import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled steering-wheel core icon. */
const icon = {
    body: '<mask id="cut-steering-wheel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 11L9.5 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M20.5 11L14.5 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 20.5" stroke="#000"/></mask><g mask="url(#cut-steering-wheel)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
