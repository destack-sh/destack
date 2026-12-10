import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled chisel core icon. */
const icon = {
    body: '<mask id="cut-chisel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.28 15.89L6.7 20.13" stroke="#000"/></mask><g mask="url(#cut-chisel)"><path vector-effect="non-scaling-stroke" d="M17.83 3.69L20.31 6.17A1 1 45 0 1 20.31 7.58L15.36 12.53L11.47 8.64L16.42 3.69A1 1 45 0 1 17.83 3.69Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 9.17L14.83 12L6.7 20.13L3.87 17.3L12 9.17Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
