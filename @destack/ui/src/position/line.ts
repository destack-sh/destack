import * as style from "@destack/style";
import { color, stroke } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal } from "@destack/view";
import { line } from "./line.stylex.ts";
import { Scroll } from "./scroll.ts";

/** The line at each end of what scrolls, drawn while `Scroll.follow` marks more past the end. */
export const scrollLine = style.create({
    ends: {
        [line.top]: { default: "transparent", ":is([data-scrollable~=top])": color.border },
        [line.bottom]: { default: "transparent", ":is([data-scrollable~=bottom])": color.border },
        boxShadow: `inset 0 ${stroke.border} 0 ${line.top}, inset 0 calc(-1 * ${stroke.border}) 0 ${line.bottom}`,
    },
    // leave the bottom open where nothing stands below
    start: {
        [line.top]: { default: "transparent", ":is([data-scrollable~=top])": color.border },
        boxShadow: `inset 0 ${stroke.border} 0 ${line.top}`,
    },
});

/** Follow the scrolling of the element this is the `ref` of, for its lines. */
export function createScrollLine(): (element: HTMLElement) => void {
    const [scroller, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createEffect(scroller, (element) =>
        element === undefined ? undefined : Scroll.follow(element),
    );

    return (element) => void setScroller(element);
}
