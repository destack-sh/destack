import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ferris-wheel core icon. */
const icon = {
    body: '<mask id="cut-ferris-wheel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.5 10A1.5 1.5 0 1 1 10.5 10A1.5 1.5 0 1 1 13.5 10Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L19 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L15.5 16.06" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L8.5 16.06" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L8.5 3.94" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L15.5 3.94" stroke="#000"/></mask><g mask="url(#cut-ferris-wheel)"><path vector-effect="non-scaling-stroke" d="M19 10A7 7 0 1 1 5 10A7 7 0 1 1 19 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 21.5L12 10L15.5 21.5"/><path vector-effect="non-scaling-stroke" d="M6.5 21.5L17.5 21.5"/>',
} satisfies IconDrawing;

export default icon;
