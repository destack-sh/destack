import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-affinity core icon. */
const icon = {
    body: '<mask id="cut-brand-affinity" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 11L15.5 17L8.5 17L12 11Z" stroke="#000"/></mask><g mask="url(#cut-brand-affinity)"><path vector-effect="non-scaling-stroke" d="M12 4L20.5 19L3.5 19L12 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
