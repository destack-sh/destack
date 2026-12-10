import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled coin core icon. */
const icon = {
    body: '<mask id="cut-coin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18 12A6 6 0 1 1 6 12A6 6 0 1 1 18 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 9.5L12.71 11.28L14.62 11.4L13.14 12.62L13.62 14.47L12 13.45L10.38 14.47L10.86 12.62L9.38 11.4L11.29 11.28L12 9.5Z" stroke="#000"/></mask><g mask="url(#cut-coin)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
