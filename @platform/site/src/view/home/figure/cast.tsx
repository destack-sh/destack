import * as style from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";

import { chrome } from "./chrome.stylex";
import { app } from "../../theme";

/** Set a figure's window floating over the page, drawn in the app theme like Home. */
export function Cast(properties: { children: JSX.Element; xstyle?: style.Styles }) {
    return (
        <div {...style.attrs(cast.window, properties.xstyle)}>
            {/* draw the window in the app's colours, its halo in the page's */}
            <div style={app} {...style.attrs(cast.app)}>
                {properties.children}
            </div>
        </div>
    );
}

/** The soft shadow of a figure's window, and the clear halo of page around it. */
export const cast = style.create({
    app: {
        display: "contents",
    },
    window: {
        borderRadius: chrome.radius,
        boxShadow: [
            `0 0 0 4px ${color.background}`,
            `0 1px 2px color-mix(in srgb, ${color.foreground} 8%, transparent)`,
            `0 12px 32px -8px color-mix(in srgb, ${color.foreground} 18%, transparent)`,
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
