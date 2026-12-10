import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lion core icon. */
const icon = {
    body: '<mask id="cut-lion" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.75 13A4.75 4.75 0 1 1 7.25 13A4.75 4.75 0 1 1 16.75 13Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.9 14.5L13.1 14.5L12 15.75L10.9 14.5ZM12 15.75L12 16.75M10.75 16.75C11.25 17.25 11.65 17.25 12 16.75C12.35 17.25 12.75 17.25 13.25 16.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.9 12A0.8 0.8 0 1 1 9.3 12A0.8 0.8 0 1 1 10.9 12ZM14.7 12A0.8 0.8 0 1 1 13.1 12A0.8 0.8 0 1 1 14.7 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-lion)"><path vector-effect="non-scaling-stroke" d="M12 3.5L13.75 5.98L16.5 4.71L16.77 7.73L19.79 8L18.52 10.75L21 12.5L18.52 14.25L19.79 17L16.77 17.27L16.5 20.29L13.75 19.02L12 21.5L10.25 19.02L7.5 20.29L7.23 17.27L4.21 17L5.48 14.25L3 12.5L5.48 10.75L4.21 8L7.23 7.73L7.5 4.71L10.25 5.98L12 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
