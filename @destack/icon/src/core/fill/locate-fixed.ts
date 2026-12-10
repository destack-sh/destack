import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled locate-fixed core icon. */
const icon = {
    body: '<mask id="cut-locate-fixed" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.25 12A2.25 2.25 0 1 1 9.75 12A2.25 2.25 0 1 1 14.25 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-locate-fixed)"><path vector-effect="non-scaling-stroke" d="M18.5 12A6.5 6.5 0 1 1 5.5 12A6.5 6.5 0 1 1 18.5 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 2.5L12 5.5"/><path vector-effect="non-scaling-stroke" d="M12 18.5L12 21.5"/><path vector-effect="non-scaling-stroke" d="M2.5 12L5.5 12"/><path vector-effect="non-scaling-stroke" d="M18.5 12L21.5 12"/>',
} satisfies IconDrawing;

export default icon;
