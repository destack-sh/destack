import { Theme, type ThemeDefinition, TYPEFACES } from "../theme/index.ts";
import { defineTheme } from "./theme.ts";

/** Destack's type: IBM Plex for interface and code text, soft Fraunces for headings. */
export const DESTACK_FONTS = {
    text: TYPEFACES.plex,
    display: '"Fraunces", "Georgia", serif',
    code: '"IBM Plex Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"',
} as const;

/** The tracking of large headings in ems, tightened so they read as one shape. */
const HEADING_TRACKING = -0.01;

/** The headings Destack sets heavier and tighter than the type scale, for Fraunces. */
export const DESTACK_TEXT = {
    "9xl": { weight: "medium", tracking: HEADING_TRACKING },
    "8xl": { weight: "medium", tracking: HEADING_TRACKING },
    "7xl": { weight: "medium", tracking: HEADING_TRACKING },
    "6xl": { weight: "medium", tracking: HEADING_TRACKING },
    "5xl": { weight: "medium", tracking: HEADING_TRACKING },
    "4xl": { weight: "medium", tracking: HEADING_TRACKING },
    "3xl": { weight: "medium", tracking: HEADING_TRACKING },
    "2xl": { weight: "medium" },
    xl: { weight: "medium", font: "display" },
    lg: { weight: "medium", font: "display" },
} as const;

/** Destack's look: a near-white page in warm chrome by day, soft indigo by night. */
export const destackTheme = defineTheme({
    name: "destack",
    base: "#8f8789",
    accent: "#f4713f",
    radius: "medium",
    ground: {
        light: { background: "#fcfaf8", foreground: "#2b2742", muted: "#f5f0eb" },
        dark: { background: "#18172b", foreground: "#f2ece1", muted: "#222039" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
    roles: {
        // set the chrome a clear warm step below the page
        sidebar: { light: "#f6f1ec", dark: "#1f1e34" },
        // raise cards and popovers a warm step off the page by day, instead of to white
        card: { from: "background", lightness: { light: 0.008, dark: 0.09 } },
        popover: { from: "background", lightness: { light: 0.008, dark: 0.115 } },
        // veil the page in warm plum by day, deep indigo by night
        scrim: { light: "#2b2742", dark: "#08071a", alpha: { light: 0.2, dark: 0.45 } },
    },
});

/** Read a package's theme from its definition, Destack's for a package without one. */
export function themeOf(definition: ThemeDefinition | undefined): Theme {
    return definition === undefined ? destackTheme : new Theme(definition);
}
