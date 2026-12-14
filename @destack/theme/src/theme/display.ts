import { present, schema } from "@destack/schema";
import { TOKENS } from "../token/index.ts";
import { HexColor, Hue } from "@destack/style";

/** The body size of each text size relative to the default medium, from 14 to 23 points over 16. */
export const TEXT_SCALES = {
    xSmall: 14 / 16,
    small: 15 / 16,
    medium: 1,
    large: 17 / 16,
    xLarge: 19 / 16,
    xxLarge: 21 / 16,
    xxxLarge: 23 / 16,
} as const;

/** The spacing of each density, one step of 4 pixels on a 32-pixel control apart. */
export const DENSITY_SCALES = {
    compact: 0.875,
    regular: 1,
    spacious: 1.125,
} as const;

/** The appearance a person sees: the device preference, light or dark. */
export const Appearance = schema.enum(["system", "light", "dark"]);
/** The appearance a person sees. */
export type Appearance = schema.Infer<typeof Appearance>;

/** The text size a person reads at. */
export const TextSize = schema.enum([
    "xSmall",
    "small",
    "medium",
    "large",
    "xLarge",
    "xxLarge",
    "xxxLarge",
]);
/** The text size a person reads at. */
export type TextSize = schema.Infer<typeof TextSize>;

/** How tightly controls and content pack. */
export const Density = schema.enum(["compact", "regular", "spacious"]);
/** How tightly controls and content pack. */
export type Density = schema.Infer<typeof Density>;

/** How much text, lines and graphics stand out, after `prefers-contrast`. */
export const Contrast = schema.enum(["system", "standard", "more"]);
/** How far text, lines and graphics stand out. */
export type Contrast = schema.Infer<typeof Contrast>;

/** A face the platform ships. */
export const Typeface = schema.enum([
    "plex",
    "inter",
    "system",
    "atkinson",
    "newsreader",
    "plexMono",
    "systemMono",
    "fraunces",
]);
/** A face the platform ships. */
export type Typeface = schema.Infer<typeof Typeface>;

/** The CSS font stack of each face, IBM Plex first. */
export const TYPEFACES: Readonly<Record<Typeface, string>> = {
    plex: '"IBM Plex Sans", "Helvetica", "Arial", sans-serif',
    inter: '"Inter", "Helvetica", "Arial", sans-serif',
    system: tokenFont("text"),
    atkinson: '"Atkinson Hyperlegible Next", "Helvetica", "Arial", sans-serif',
    newsreader: '"Newsreader", "Georgia", serif',
    plexMono: '"IBM Plex Mono", ui-monospace, "SFMono-Regular", "Menlo", monospace',
    systemMono: tokenFont("code"),
    fraunces: '"Fraunces", "Georgia", serif',
};

/** The motion of transitions: the device preference, full or reduced to none. */
export const Motion = schema.enum(["system", "full", "reduced"]);
/** The motion of transitions. */
export type Motion = schema.Infer<typeof Motion>;

/** An accent: a hue, drawn in the theme's own color, or any color. */
export const Accent = schema.union([Hue, HexColor]);
/** An accent. */
export type Accent = schema.Infer<typeof Accent>;

/** How a person wants pages displayed, each choice read from its setting. */
export const Display = schema.object({
    /** The appearance: light, dark, or the device's with system. */
    appearance: Appearance,
    /** The size of text. */
    textSize: TextSize,
    /** The spacing of controls, or null for the theme's. */
    density: Density.nullable(),
    /** The contrast: standard, more, or the device's with system. */
    contrast: Contrast,
    /** The motion: full, reduced, or the device's with system. */
    motion: Motion,
    /** A hue or a color in place of the theme's accent, or null for the theme's. */
    accent: Accent.nullable(),
    /** The interface face, or null for the theme's. */
    typeface: Typeface.exclude(["systemMono", "fraunces"]).nullable(),
});
/** How a person wants pages displayed. */
export type Display = schema.Infer<typeof Display>;

/** The display of a person who changed nothing: each setting's default. */
export const DEFAULT_DISPLAY: Display = {
    appearance: "system",
    textSize: "medium",
    density: null,
    contrast: "system",
    motion: "system",
    accent: null,
    typeface: null,
};

/** Read the CSS stack of a token font, which the system faces take. */
function tokenFont(name: "text" | "code"): string {
    const [, stack] = present(
        TOKENS.entry(["font", name]).values(1)[0],
        `the token font '${name}'`,
    );

    return stack;
}
