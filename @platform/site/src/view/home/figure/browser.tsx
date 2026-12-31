import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, stroke } from "@destack/theme/tokens.stylex";

import { chrome } from "./chrome.stylex";
import { surfaces } from "@destack/theme/surface.stylex";

/** The chrome of a drawn window: its frame, a browser's tabs and address, and its page. */
export const browserStyles = style.create({
    browser: {
        // paint the page area in the page colour, as a browser shows the site's background
        backgroundColor: surfaces.ground,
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
        gridTemplateRows: { default: "auto minmax(0, 1fr)", [media.maxMd]: "minmax(0, 1fr)" },
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
    },
    // drop the browser on phones, where the app fills the screen
    bars: { display: { default: "block", [media.maxMd]: "none" }, minWidth: 0 },
    tabs: {
        alignItems: "center",
        backgroundColor: color.muted,
        color: color.mutedForeground,
        display: "flex",
        gap: "0.625rem",
        height: "2.375rem",
        paddingInline: "0.875rem",
    },
    // join the tab shown to the toolbar under it
    tab: {
        alignItems: "center",
        alignSelf: "end",
        backgroundColor: surfaces.ground,
        borderStartEndRadius: "8px",
        borderStartStartRadius: "8px",
        color: color.foreground,
        display: "flex",
        gap: "0.5rem",
        height: "2rem",
        inlineSize: "13rem",
        marginInlineStart: "0.5rem",
        paddingInline: "0.625rem",
    },
    favicon: { blockSize: "1rem", borderRadius: "4px", flexShrink: 0, inlineSize: "1rem" },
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
    // stand the window's buttons over the rail, as macOS does
    lights: {
        blockSize: "2.5rem",
        display: { default: "flex", [media.maxMd]: "none" },
        insetBlockStart: 0,
        insetInlineStart: "0.75rem",
        position: "absolute",
        zIndex: 3,
    },
    tools: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        flexShrink: 0,
        gap: "0.875rem",
    },
    omnibox: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: "999px",
        color: color.mutedForeground,
        display: "flex",
        flexGrow: 1,
        gap: "0.5rem",
        height: "1.75rem",
        minWidth: 0,
        paddingInline: "0.875rem",
    },
    url: {
        alignItems: "baseline",
        display: "flex",
        flexGrow: 1,
        minWidth: 0,
        overflow: "clip",
        // leave room for a marker
        overflowClipMargin: "14px",
        whiteSpace: "nowrap",
    },
    host: {
        color: color.foreground,
    },
    // leave the window's buttons their room, as the desktop app does
    native: {
        "--titlebar-area-height": { default: "2.5rem", [media.maxMd]: "0px" },
        "--titlebar-area-x": { default: "4.5rem", [media.maxMd]: "0px" },
        gridRow: "1 / -1",
    },
    // measure the space inside as its size container
    viewport: {
        gridColumn: "1 / -1",
        gridRow: { default: "2", [media.maxMd]: "1" },
        containerType: "size",
        minHeight: 0,
        overflow: "clip",
        position: "relative",
    },
});
