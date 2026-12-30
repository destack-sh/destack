import type { SwatchName } from "@destack/style";
import { color, swatch } from "../token/tokens.stylex.ts";

/** The name of a theme's swatch: the accent, a status, or one people pick. */
type Name = "accent" | "destructive" | "success" | "warning" | "info" | SwatchName;

/** The colors of one swatch by role, each a CSS value. */
export class Swatch {
    /** The solid fill, such as a filled button. */
    readonly solid: string;
    /** The label reading on the solid fill. */
    readonly label: string;
    /** The tint, such as a tag's background. */
    readonly tint: string;
    /** The text reading on the tint. */
    readonly tintText: string;
    /** The text on every surface, such as a link. */
    readonly text: string;
    /** The graphics on the page, such as a chart's line or a tag's dot. */
    readonly mark: string;
    /** The hue itself, behind a drawing with its own ink, such as an emblem. */
    readonly seed: string;

    /** Create a swatch from its colors by role. */
    constructor(
        colors: Pick<Swatch, "solid" | "label" | "tint" | "tintText" | "text" | "mark" | "seed">,
    ) {
        // fills and what reads on them
        this.solid = colors.solid;
        this.label = colors.label;
        this.tint = colors.tint;
        this.tintText = colors.tintText;

        // text and graphics on the page
        this.text = colors.text;
        this.mark = colors.mark;

        // the hue behind a drawing
        this.seed = colors.seed;
    }

    /** Read a swatch's colors from the theme's tokens by its name. */
    static of(name: Name): Swatch {
        // set the text and page colors as ink and paper, each filled with the other
        if (name === "foreground" || name === "background") {
            const [ink, paper] =
                name === "foreground"
                    ? [color.foreground, color.background]
                    : [color.background, color.foreground];

            return new Swatch({
                solid: ink,
                label: paper,
                tint: color.muted,
                tintText: color.foreground,
                text: ink,
                mark: ink,
                seed: ink,
            });
        }
        // read any other from its own tokens
        else {
            return new Swatch({
                solid: swatch[`${name}Solid`],
                label: swatch[`${name}Label`],
                tint: swatch[`${name}Tint`],
                tintText: swatch[`${name}TintText`],
                text: swatch[`${name}Text`],
                mark: swatch[`${name}Mark`],
                seed: swatch[`${name}Seed`],
            });
        }
    }
}

/** Every swatch of the theme by name. */
export const swatches = {
    accent: Swatch.of("accent"),
    destructive: Swatch.of("destructive"),
    success: Swatch.of("success"),
    warning: Swatch.of("warning"),
    info: Swatch.of("info"),
    foreground: Swatch.of("foreground"),
    background: Swatch.of("background"),
    gray: Swatch.of("gray"),
    brown: Swatch.of("brown"),
    red: Swatch.of("red"),
    orange: Swatch.of("orange"),
    yellow: Swatch.of("yellow"),
    green: Swatch.of("green"),
    cyan: Swatch.of("cyan"),
    blue: Swatch.of("blue"),
    purple: Swatch.of("purple"),
    pink: Swatch.of("pink"),
} satisfies Readonly<Record<Name, Swatch>>;
