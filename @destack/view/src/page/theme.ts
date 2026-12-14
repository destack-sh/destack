import { DEFAULT_DISPLAY, type Display, type Theme } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { type Accessor, createContext, useContext } from "solid-js";

/** The theme the page shows, Destack's outside a page. */
export const ThemeContext = createContext<Accessor<Theme>>(() => destackTheme);

/** The display the page shows in, the default outside a page. */
export const DisplayContext = createContext<Accessor<Display>>(() => DEFAULT_DISPLAY);

/** Read the theme the page shows: the person's own or Destack's, the package's for a visitor. */
export function useTheme(): Accessor<Theme> {
    return useContext(ThemeContext);
}

/** Read the display the page shows in: the person's display settings, else the defaults. */
export function useDisplay(): Accessor<Display> {
    return useContext(DisplayContext);
}
