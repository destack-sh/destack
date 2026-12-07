import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";

import { chrome } from "./chrome.stylex";

/** Set a figure's window floating over the page, drawn in the page's theme. */
export function Cast(properties: { children: JSX.Element; xstyle?: style.Styles }) {
    return <div {...style.attrs(cast.window, properties.xstyle)}>{properties.children}</div>;
}

/** The hairline and soft shadow of a figure's window over the glass. */
export const cast = style.create({
    window: {
        // square the window on phones, where it runs edge to edge
        borderRadius: { default: chrome.radius, [media.maxMd]: 0 },
        // lift the window off the glass as a solid sheet: a hairline, then a soft drop
        boxShadow: [
            `0 0 0 1px color-mix(in oklab, ${color.foreground} 10%, transparent)`,
            `0 1px 3px color-mix(in oklab, ${color.foreground} 8%, transparent)`,
        ].join(", "),
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "minmax(0, 1fr)",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
        position: "relative",
    },
});
