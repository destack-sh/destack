import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled germ-off core icon. */
const icon = {
    body: '<mask id="cut-germ-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-germ-off)"><mask id="cut-germ" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.1 11A1.1 1.1 0 1 1 8.9 11A1.1 1.1 0 1 1 11.1 11L11.1 11ZM14.9 13.5A0.9 0.9 0 1 1 13.1 13.5A0.9 0.9 0 1 1 14.9 13.5ZM13.1 9.25A0.6 0.6 0 1 1 11.9 9.25A0.6 0.6 0 1 1 13.1 9.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-germ)"><path vector-effect="non-scaling-stroke" d="M9.46 6.97C11.15 6.32 12.68 6.45 14.05 7.36C15.42 8.27 16.43 9.51 17.1 11.06C17.76 12.61 17.47 13.98 16.24 15.17C15.01 16.36 13.56 17.03 11.89 17.18C10.23 17.33 8.98 16.7 8.14 15.29C7.3 13.88 6.89 12.3 6.9 10.56C6.91 8.82 7.77 7.62 9.46 6.97Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M12 6.25L12 4M15.91 8.88L17.67 7.48M17.85 13.34L20.04 13.84M14.28 16.73L15.25 18.76M9.51 17.18L8.53 19.21M7.13 13.11L4.93 13.61M7.11 8.1L5.35 6.7"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
