import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, stroke } from "@destack/theme/tokens.stylex";

import { chrome } from "./chrome.stylex";
import { palette } from "../../palette.stylex";

/** A mock narrower than a phone screen, which then takes its phone layout. */
const NARROW = "@container (max-width: 479px)";

/** The chrome of a drawn browser: its frame, toolbar, address bar and viewport. */
export const browserStyles = style.create({
    browser: {
        // paint the page area in the page colour, as a browser shows the site's background
        backgroundColor: color.background,
        borderBlockWidth: stroke.border,
        borderColor: color.border,
        // square the window on phones, where it runs edge to edge
        borderInlineWidth: { default: stroke.border, [media.maxMd]: 0 },
        borderRadius: { default: chrome.radius, [media.maxMd]: 0 },
        borderStyle: "solid",
        color: color.foreground,
        display: "grid",
        fontSize: "0.8125rem",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "auto minmax(0, 1fr)",
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
    },
    toolbar: {
        alignItems: "center",
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        display: "flex",
        gap: "0.875rem",
        height: chrome.toolbar,
        minWidth: 0,
        paddingInline: "0.875rem",
    },
    desktopOnly: {
        display: { default: "inline-flex", [NARROW]: "none" },
    },
    path: {
        display: { default: "inline", [NARROW]: "none" },
    },
    tools: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        flexShrink: 0,
        gap: "0.875rem",
    },
    profile: {
        alignItems: "center",
        backgroundColor: palette.teal,
        borderRadius: "50%",
        color: "white",
        display: "inline-flex",
        fontSize: "0.6rem",
        fontWeight: 700,
        height: "1.25rem",
        justifyContent: "center",
        width: "1.25rem",
    },
    omnibox: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: "999px",
        color: color.mutedForeground,
        display: "flex",
        flexGrow: 1,
        gap: "0.5rem",
        height: "1.875rem",
        minWidth: 0,
        paddingInline: "0.875rem",
    },
    url: {
        alignItems: "baseline",
        display: "flex",
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        whiteSpace: "nowrap",
    },
    host: {
        color: color.foreground,
    },
    viewport: {
        gridColumn: "1 / -1",
        gridRow: "2",
        maskImage: "linear-gradient(to bottom, black calc(100% - 1rem), transparent)",
        minHeight: 0,
        overflow: "clip",
        position: "relative",
        // fade on the viewport's own layer, so the mask is never redrawn as the site scrolls
        willChange: "transform",
    },
});
