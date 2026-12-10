import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the message-circle-star core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 4c4.75 0 8.5 3 8.5 6.75S16.75 17.5 12 17.5c-.85 0-1.7-.1-2.5-.3L4.75 20.5l1.35-4C4.4 15.1 3.5 13.1 3.5 10.75 3.5 7 7.25 4 12 4Z"/><g transform="translate(12 10.75) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L14.35 9.26L20.56 9.72L15.8 13.74L17.29 19.78L12 16.5L6.71 19.78L8.2 13.74L3.44 9.72L9.65 9.26L12 3.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
