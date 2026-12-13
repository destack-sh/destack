import type { Theme } from "@destack/theme";
import * as style from "@destack/style";
import { color, radius, stroke } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";

/** The styles of a theme's swatch: its two backgrounds split on a diagonal, its accent as a dot. */
const styles = style.create({
    swatch: {
        display: "inline-grid",
        placeItems: "center",
        flexShrink: 0,
        inlineSize: "1.25em",
        blockSize: "1.25em",
        borderRadius: radius[1],
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
    },
    dot: {
        inlineSize: "0.5em",
        blockSize: "0.5em",
        borderRadius: radius.full,
    },
});

/** The colors of a theme's swatch. */
const fills = style.create({
    fill: (fill: string) => ({ backgroundColor: fill }),
    split: (light: string, dark: string) => ({
        backgroundImage: `linear-gradient(to bottom right, ${light} 50%, ${dark} 50%)`,
    }),
});

/** The properties of a theme's swatch. */
export interface ThemeSwatchProperties {
    /** The theme. */
    readonly theme: Theme;
}

/** Render a theme as its light and dark backgrounds with a dot of its accent. */
export function ThemeSwatch(properties: ThemeSwatchProperties): JSX.Element {
    // read both backgrounds, and the accent as light shows it
    const light = () => properties.theme.sample("background", "light");
    const dark = () => properties.theme.sample("background", "dark");
    const accent = () => properties.theme.sample("solid", "light");

    return (
        <span
            aria-hidden="true"
            data-slot="theme-swatch"
            {...style.attrs(styles.swatch, fills.split(light(), dark()))}
        >
            <span {...style.attrs(styles.dot, fills.fill(accent()))} />
        </span>
    );
}
