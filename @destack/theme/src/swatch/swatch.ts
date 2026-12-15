import type { SWATCHES } from "@destack/style";
import { color, swatch } from "../token/tokens.stylex.ts";

/** The name of a swatch: the accent, a status, or one people pick. */
export type SwatchName =
    | "accent"
    | "destructive"
    | "success"
    | "warning"
    | "info"
    | (typeof SWATCHES)[number];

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

    /** Create a swatch from its colors by role. */
    constructor(colors: Pick<Swatch, "solid" | "label" | "tint" | "tintText" | "text" | "mark">) {
        // fills and what reads on them
        this.solid = colors.solid;
        this.label = colors.label;
        this.tint = colors.tint;
        this.tintText = colors.tintText;

        // text and graphics on the page
        this.text = colors.text;
        this.mark = colors.mark;
    }

    /** Read a swatch's colors from the theme's tokens, which every swatch but text and page has. */
    static of(name: Exclude<SwatchName, "foreground" | "background">): Swatch {
        return new Swatch({
            solid: swatch[`${name}Solid`],
            label: swatch[`${name}Label`],
            tint: swatch[`${name}Tint`],
            tintText: swatch[`${name}TintText`],
            text: swatch[`${name}Text`],
            mark: swatch[`${name}Mark`],
        });
    }
}

/** Every swatch of the theme by name. */
export const swatches = {
    accent: Swatch.of("accent"),
    destructive: Swatch.of("destructive"),
    success: Swatch.of("success"),
    warning: Swatch.of("warning"),
    info: Swatch.of("info"),
    // the text color, filled with the page color on it, as ink on paper
    foreground: new Swatch({
        solid: color.foreground,
        label: color.background,
        tint: color.muted,
        tintText: color.foreground,
        text: color.foreground,
        mark: color.foreground,
    }),
    // the page color, filled with the text color on it, as paper on ink
    background: new Swatch({
        solid: color.background,
        label: color.foreground,
        tint: color.muted,
        tintText: color.foreground,
        text: color.background,
        mark: color.background,
    }),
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
} satisfies Readonly<Record<SwatchName, Swatch>>;
