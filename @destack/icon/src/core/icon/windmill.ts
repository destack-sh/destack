import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the windmill core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M9.5 21l1.25-9.5h2.5L14.5 21Z"/><path vector-effect="non-scaling-stroke" d="M7.5 21h9"/><g transform="rotate(45 12 8.5)"><path vector-effect="non-scaling-stroke" d="M12 8.5V2.5M12 8.5h6M12 8.5v6M12 8.5H6"/><path vector-effect="non-scaling-stroke" d="M12 3h2v4h-2ZM17.5 8.5v2h-4v-2ZM12 14h-2v-4h2ZM6.5 8.5v-2h4v2Z"/></g>',
} satisfies IconDrawing;

export default icon;
