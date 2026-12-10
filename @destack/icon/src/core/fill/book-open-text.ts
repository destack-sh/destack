import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled book-open-text core icon. */
const icon = {
    body: '<mask id="cut-book-open-text" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 6.5L12 19.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 8.5L9.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 11.5L9.5 11.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 8.5L17.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 11.5L17.5 11.5" stroke="#000"/></mask><g mask="url(#cut-book-open-text)"><path vector-effect="non-scaling-stroke" d="M12 6.5C10 5 7.5 4.5 4 4.5L4 17.5C7.5 17.5 10 18 12 19.5C14 18 16.5 17.5 20 17.5L20 4.5C16.5 4.5 14 5 12 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
