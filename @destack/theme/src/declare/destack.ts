import { Theme, type ThemeDefinition } from "../theme/index.ts";
import { defineTheme } from "./theme.ts";

/** Destack's type: IBM Plex for interface and code text, soft Fraunces for headings. */
export const DESTACK_FONTS = {
    text: "plex",
    display: "fraunces",
    code: "plexMono",
} as const;

/** The tracking of large headings in ems, tightened so they read as one shape. */
const HEADING_TRACKING = -0.01;

/** The styles Destack sets heavier, its large sizes and its Fraunces title tighter. */
export const DESTACK_TEXT = {
    // roles
    title: { weight: "medium", tracking: HEADING_TRACKING },
    heading1: { weight: "medium" },
    heading2: { weight: "medium" },
    heading3: { weight: "medium" },

    // sizes
    "9xl": { weight: "medium", tracking: HEADING_TRACKING },
    "8xl": { weight: "medium", tracking: HEADING_TRACKING },
    "7xl": { weight: "medium", tracking: HEADING_TRACKING },
    "6xl": { weight: "medium", tracking: HEADING_TRACKING },
    "5xl": { weight: "medium", tracking: HEADING_TRACKING },
    "4xl": { weight: "medium", tracking: HEADING_TRACKING },
    "3xl": { weight: "medium", tracking: HEADING_TRACKING },
    "2xl": { weight: "medium" },
    xl: { weight: "medium" },
    lg: { weight: "medium" },
} as const;

/** Destack's look: a near-white page in warm chrome by day, warm graphite by night. */
export const destackTheme = defineTheme({
    name: "destack",
    base: "#8c8781",
    accent: "#f4713f",
    radius: "medium",
    ground: {
        light: { background: "#fcfaf8", foreground: "#262321", muted: "#f5f0eb" },
        dark: { background: "#181716", foreground: "#f2ece1", muted: "#242220" },
    },
    fonts: DESTACK_FONTS,
    text: DESTACK_TEXT,
    roles: {
        // set the chrome a clear warm step below the page
        sidebar: { light: "#f6f1ec", dark: "#121110" },
        // raise cards and popovers a warm step off the page by day, instead of to white
        card: { from: "background", lightness: { light: 0.008, dark: 0.09 } },
        popover: { from: "background", lightness: { light: 0.008, dark: 0.115 } },
        // veil the page in warm black by day and by night
        scrim: { light: "#262321", dark: "#0a0908", alpha: { light: 0.2, dark: 0.45 } },
    },
});

/** Read a package's theme from its definition, Destack's for a package without one. */
export function themeOf(definition: ThemeDefinition | undefined): Theme {
    return definition === undefined ? destackTheme : new Theme(definition);
}
