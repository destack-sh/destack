import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shopping-cart-plus core icon. */
const icon = {
    body: '<mask id="cut-shopping-cart-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(13.25 11) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g></g></mask><g mask="url(#cut-shopping-cart-plus)"><path vector-effect="non-scaling-stroke" d="M2.5 3.5L5 3.5L7.2 15L18.5 15L20.75 7L5.75 7" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10.5 19.25A1.5 1.5 0 1 1 7.5 19.25A1.5 1.5 0 1 1 10.5 19.25ZM18.5 19.25A1.5 1.5 0 1 1 15.5 19.25A1.5 1.5 0 1 1 18.5 19.25Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
