import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hot-air-balloon core icon. */
const icon = {
    body: '<mask id="cut-hot-air-balloon" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 2.5C10 4.5 9 7 9 9.5C9 12 10 14.5 9.5 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 2.5C14 4.5 15 7 15 9.5C15 12 14 14.5 14.5 17" stroke="#000"/></mask><g mask="url(#cut-hot-air-balloon)"><path vector-effect="non-scaling-stroke" d="M12 2.5A7 7 0 0 1 19 9.5C19 12.5 16.5 15 14.5 17L9.5 17C7.5 15 5 12.5 5 9.5A7 7 0 0 1 12 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.25 18.5L13.75 18.5A0.75 0.75 0 0 1 14.5 19.25L14.5 20.75A0.75 0.75 0 0 1 13.75 21.5L10.25 21.5A0.75 0.75 0 0 1 9.5 20.75L9.5 19.25A0.75 0.75 0 0 1 10.25 18.5Z"/>',
} satisfies IconDrawing;

export default icon;
