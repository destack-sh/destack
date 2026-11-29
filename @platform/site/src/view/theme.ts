import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";

/** The dark theme root of surfaces that stay night in both appearances, like the sky bands. */
export const night = destackTheme.variables({ ...DEFAULT_DISPLAY, appearance: "dark" });

/** The app theme of figure windows, compact and in small text as a window drawn smaller. */
export const app = Object.fromEntries(
    Object.entries(
        destackTheme.variables({ ...DEFAULT_DISPLAY, density: "compact", textSize: "small" }),
    ).filter(([name]) => name !== "color-scheme"),
);
