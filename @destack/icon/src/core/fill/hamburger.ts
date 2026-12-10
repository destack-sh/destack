import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hamburger core icon. */
const icon = {
    body: '<mask id="cut-hamburger" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.79 7.86A0.55 0.55 0 1 1 8.69 7.86A0.55 0.55 0 1 1 9.79 7.86Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.01 6.71A0.55 0.55 0 1 1 11.91 6.71A0.55 0.55 0 1 1 13.01 6.71Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.77 8.32A0.55 0.55 0 1 1 14.67 8.32A0.55 0.55 0 1 1 15.77 8.32Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-hamburger)"><path vector-effect="non-scaling-stroke" d="M4.18 11.08A7.82 6.44 0 0 1 19.82 11.08L4.18 11.08Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4.87 13.38L19.13 13.38A1.15 1.15 0 0 1 20.28 14.53L20.28 14.53A1.15 1.15 0 0 1 19.13 15.68L4.87 15.68A1.15 1.15 0 0 1 3.72 14.53L3.72 14.53A1.15 1.15 0 0 1 4.87 13.38Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4.18 17.98L19.82 17.98L19.82 18.44A1.84 1.84 0 0 1 17.98 20.28L6.02 20.28A1.84 1.84 0 0 1 4.18 18.44L4.18 17.98Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
