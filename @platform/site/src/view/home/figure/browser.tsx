import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, stroke } from "@destack/theme/tokens.stylex";

import { palette } from "../../palette.stylex";
import { chrome } from "./chrome.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import { safeArea } from "@destack/ui/shell.stylex";

/** The chrome of a drawn window: its frame, a browser's tabs and address, and its page. */
export const browserStyles = style.create({
    browser: {
        // paint the page area in the page colour, as a browser shows the site's background
        backgroundColor: surfaces.ground,
        borderColor: color.border,
        borderRadius: chrome.radius,
        borderStyle: "solid",
        borderWidth: stroke.border,
        color: color.foreground,
        display: "grid",
        fontSize: "0.8125rem",
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "auto minmax(0, 1fr)",
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
        position: "relative",
    },
    // cover the window inside its bezel, for sheets to rise in
    screen: { inset: 0, pointerEvents: "none", position: "absolute", visibility: "hidden" },
    // frame your space on a phone in its bezel
    phone: {
        borderColor: { default: color.border, [media.maxMd]: palette.bezel },
        borderRadius: { default: chrome.radius, [media.maxMd]: chrome.phone },
        borderWidth: { default: stroke.border, [media.maxMd]: "7px" },
    },
    // round the shadow with the window
    cast: { borderRadius: { default: chrome.radius, [media.maxMd]: chrome.phone } },
    // stand over the app on a phone alone
    status: {
        display: { default: "none", [media.maxMd]: "block" },
        gridColumn: "1 / -1",
        gridRow: "1",
    },
    clock: { blockSize: "44px" },
    // show the address in the middle, as the browser of a phone does
    site: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderRadius: "999px",
        color: color.mutedForeground,
        display: "flex",
        gap: "0.5rem",
        height: "2.25rem",
        justifyContent: "center",
        marginBlock: "0.25rem",
        marginInline: "1rem",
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
    name: {
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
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
        gridRow: { default: "1 / -1", [media.maxMd]: "2" },
    },
    // measure the space inside as its size container
    viewport: {
        // leave the room of the real screen's notch to the page around
        [safeArea.top]: "0px",
        [safeArea.right]: "0px",
        [safeArea.bottom]: "0px",
        [safeArea.left]: "0px",
        gridColumn: "1 / -1",
        gridRow: "2",
        containerType: "size",
        minHeight: 0,
        overflow: "clip",
        position: "relative",
    },
});
