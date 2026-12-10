import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rat core icon. */
const icon = {
    body: '<mask id="cut-rat" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.85 12.5A0.85 0.85 0 1 1 9.15 12.5A0.85 0.85 0 1 1 10.85 12.5ZM14.85 12.5A0.85 0.85 0 1 1 13.15 12.5A0.85 0.85 0 1 1 14.85 12.5ZM13 19A1 1 0 1 1 11 19A1 1 0 1 1 13 19Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-rat)"><path vector-effect="non-scaling-stroke" d="M12 20.5C9 19 6 16 6 12.5A6 6 0 0 1 18 12.5C18 16 15 19 12 20.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M6.55 10A3 3 0 1 1 9.5 7.05M14.5 7.05A3 3 0 1 1 17.45 10" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 16.25L3.5 15.5M8.75 17.75L4.5 18.5M16 16.25L20.5 15.5M15.25 17.75L19.5 18.5"/>',
} satisfies IconDrawing;

export default icon;
