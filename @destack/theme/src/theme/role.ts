import { schema } from "@destack/schema";
import { Color, type ContrastMeasure, HexColor } from "@destack/style";
import { type ColorScheme, Palette } from "../palette/index.ts";

/** An APCA lightness contrast Lc a role needs. */
export interface Floor {
    /** The magnitude at the standard contrast. */
    readonly standard: number;
    /** The magnitude at the most contrast. */
    readonly more: number;
}

/** The APCA-W3 bronze level for body text, Lc 75, and its fluent level, Lc 90. */
export const BODY_CONTRAST: Floor = { standard: 75, more: 90 };

/** The APCA-W3 bronze level for content text other than body text, Lc 60. */
export const CONTENT_CONTRAST: Floor = { standard: 60, more: 90 };

/** The contrast of labels on solid fills, Lc 60, and Lc 75 at the most. */
export const LABEL_CONTRAST: Floor = { standard: 60, more: 75 };

/** The WCAG 2.2 AA contrast ratio of normal text, the least a label on a solid fill takes. */
export const LABEL_RATIO = 4.5;

/** The contrast of graphics such as chart marks and focus rings. */
export const GRAPHIC_CONTRAST: Floor = { standard: 45, more: 60 };

/** The contrast of borders and dividers, free at the standard contrast and Lc 30 at the most. */
export const LINE_CONTRAST: Floor = { standard: 0, more: 30 };

/** The background's OKLCH lightness in each appearance. */
export const BACKGROUND_LIGHTNESS: Lightness = { light: 0.993, dark: 0.187 };

/** The OKLCH lightness body text starts its search from in each appearance. */
const TEXT_LIGHTNESS: Lightness = { light: 0.242, dark: 0.948 };

/** The OKLCH lightness secondary text starts its search from in each appearance. */
const MUTED_LIGHTNESS: Lightness = { light: 0.502, dark: 0.768 };

/** The OKLCH lightness text on a hue's tint starts its search from in each appearance. */
const TINT_TEXT_LIGHTNESS: Lightness = { light: 0.335, dark: 0.915 };

/** The OKLCH lightness of a tint over the background, above the cards by night. */
const TINT_OFFSET: Lightness = { light: -0.034, dark: 0.16 };

/** The least OKLCH lightness of a tint, where a hue still shows on true black. */
const TINT_LEAST = 0.28;

/** The share of a hue's chroma in a tint: all in light, under half in dark. */
const TINT_CHROMA: Lightness = { light: 1, dark: 0.45 };

/** The light label candidate on solid colors. */
const WHITE = Color.parse("#ffffff");

/** The halvings of the opacity search, enough for a step below one 8-bit alpha level. */
const OPACITY_STEPS = 9;

/** The OKLCH lightness of a card over the background: white by day, above the panels by night. */
const CARD_OFFSET: Lightness = { light: 0.02, dark: 0.09 };

/** The OKLCH lightness of a popover over the background: white by day, above the cards by night. */
const POPOVER_OFFSET: Lightness = { light: 0.02, dark: 0.115 };

/** The lightness offset of the chrome from the page, a shade below it. */
const SIDEBAR_OFFSET: Lightness = { light: -0.018, dark: -0.045 };

/** How a shifted color's chroma follows its lightness, by eye: 0 not at all, 1 in proportion. */
const CHROMA_EXPONENT = 0.5;

/** No lightness offset: another role's own color. */
const SAME: Lightness = { light: 0, dark: 0 };

/** The opacity of the text color in quiet fills, after Radix Colors' third alpha steps. */
const MUTED_ALPHA = { light: 0.045, dark: 0.1 } as const;

/** The opacity of the text color over a hovered item, after Material's state layers. */
const HOVER_ALPHA = 0.04;

/** The opacity of the text color over a selected item, after Material's state layers. */
const SELECTED_ALPHA = 0.06;

/** The opacity of the hue's solid over selected text. */
const HIGHLIGHT_ALPHA = 0.3;

/** The opacity of the text color in hairlines, as the sixth steps of Radix Colors. */
const LINE_ALPHA = { light: 0.1, dark: 0.15 } as const;

/** The opacity of the text color in the lines of controls, as the seventh steps of Radix Colors. */
const INPUT_ALPHA = { light: 0.2, dark: 0.25 } as const;

/** The opacity of the scrim behind modal surfaces, after Primer's backdrops: light by day. */
const SCRIM_ALPHA = { light: 0.2, dark: 0.45 } as const;

/** The scrim's lightness from the text color: the text's own by day, black by night. */
const SCRIM_OFFSET: Lightness = { light: 0, dark: -1 };

/** The neutral role names, which the color tokens list in order. */
export const NEUTRAL_NAMES = [
    "background",
    "card",
    "popover",
    "sidebar",
    "foreground",
    "inverse",
    "mutedForeground",
    "muted",
    "hover",
    "selected",
    "highlight",
    "border",
    "input",
    "ring",
    "scrim",
] as const;

/** The swatch role names, which every hue resolves and the swatch tokens list per hue in order. */
export const SWATCH_COLORS = [
    "solid",
    "label",
    "tint",
    "tintText",
    "text",
    "mark",
    "seed",
] as const;

/** A color of a swatch. */
export type SwatchColor = (typeof SWATCH_COLORS)[number];

/** Report whether a role is a swatch role. */
export function isSwatchColor(name: string): name is SwatchColor {
    return SWATCH_COLORS.some((color) => color === name);
}

/** The color role names: the neutral roles, then the swatch roles. */
export const ROLE_NAMES = [...NEUTRAL_NAMES, ...SWATCH_COLORS] as const;

/** The palette names of a resolution: the base, and the hue its swatch roles grow from. */
export const PALETTE_NAMES = ["base", "hue"] as const;

/** A palette name of a theme. */
export const PaletteName = schema.enum(PALETTE_NAMES);
/** A palette name of a theme. */
export type PaletteName = schema.Infer<typeof PaletteName>;

/** The palettes of a theme by name. */
export type Palettes = Readonly<Record<PaletteName, Palette>>;

/** An OKLCH lightness in each appearance. */
export interface Lightness {
    /** The light appearance's lightness. */
    readonly light: number;
    /** The dark appearance's lightness. */
    readonly dark: number;
}

/** The roles a role reads on, at least one. */
type Grounds = readonly [RoleName, ...RoleName[]];

/** The roles a role reads on and the contrast it needs on each. */
export interface Reading {
    /** The roles it reads on, the first the one it blends over. */
    readonly on: Grounds;
    /** The contrast it needs. */
    readonly contrast: Floor;
}

/** Where a role's color comes from. */
export type RoleSource =
    | {
          /** Another role's color at a lightness offset, in the same hue, its chroma scaled. */
          readonly kind: "shift";
          /** The role. */
          readonly from: RoleName;
          /** The lightness offset. */
          readonly lightness: Lightness;
          /** The opacity from 0 to 1, opaque when absent. */
          readonly alpha?: Alpha;
      }
    | {
          /** A palette's tone, moved away from the role it reads on until it reads. */
          readonly kind: "tone";
          /** The palette. */
          readonly palette: PaletteName;
          /** The lightness, or its offset from another role's. */
          readonly lightness: Lightness;
          /** The role whose lightness the lightness offsets, absolute when absent. */
          readonly from?: RoleName;
          /** The least lightness, none when absent. */
          readonly least?: number;
          /** The share of the palette's chroma in each appearance, all when absent. */
          readonly chroma?: Lightness;
          /** The opacity from 0 to 1, opaque when absent. */
          readonly alpha?: Alpha;
      }
    | {
          /** A palette's seed, shifted by the least lightness that lets it and its label read. */
          readonly kind: "solid";
          /** The palette. */
          readonly palette: PaletteName;
      }
    | {
          /** White, or the darkest text of the base or of the palette under it. */
          readonly kind: "label";
      }
    | {
          /** Explicit colors. */
          readonly kind: "color";
          /** The light appearance's six-digit sRGB hex color. */
          readonly light: string;
          /** The dark appearance's six-digit sRGB hex color. */
          readonly dark: string;
          /** The opacity from 0 to 1, opaque when absent. */
          readonly alpha?: Alpha;
      };

/** A color role name. */
export const RoleName = schema.enum(ROLE_NAMES);
/** A color role name. */
export type RoleName = schema.Infer<typeof RoleName>;

/** An OKLCH lightness or lightness offset in each appearance. */
const LightnessPair = schema.object({
    /** The light appearance's value. */
    light: schema.number().min(-1).max(1),
    /** The dark appearance's value. */
    dark: schema.number().min(-1).max(1),
});

/** An opacity from 0 to 1. */
const Opacity = schema.number().min(0).max(1);

/** An opacity from 0 to 1, one for both appearances or one in each. */
const Alpha = schema.union([Opacity, schema.object({ light: Opacity, dark: Opacity })]);
/** An opacity, one for both appearances or one in each. */
export type Alpha = schema.Infer<typeof Alpha>;

/** A theme's replacement for one role, in the sources the built-in roles use. */
export const RoleOverride = schema.union([
    schema.object({
        /** The palette. */
        palette: PaletteName,
        /** The tone's OKLCH lightness, or its offset from the role it follows. */
        lightness: LightnessPair,
        /** The role whose lightness the lightness offsets, absolute when absent. */
        from: RoleName.exactOptional(),
        /** The opacity, opaque when absent. */
        alpha: Alpha.exactOptional(),
    }),
    schema.object({
        /** The palette whose seed the role takes. */
        palette: PaletteName,
    }),
    schema.object({
        /** The role whose color this one takes, keeping its chroma and hue. */
        from: RoleName,
        /** The lightness offset from that role. */
        lightness: LightnessPair,
        /** The opacity, opaque when absent. */
        alpha: Alpha.exactOptional(),
    }),
    schema.object({
        /** The light appearance's color. */
        light: HexColor,
        /** The dark appearance's color. */
        dark: HexColor,
        /** The opacity, opaque when absent. */
        alpha: Alpha.exactOptional(),
    }),
]);
/** A theme's replacement for one role. */
export type RoleOverride = schema.Infer<typeof RoleOverride>;

/** A color role: where its color comes from, what it reads on and what its label needs. */
export class Role {
    /** Where the color comes from. */
    readonly source: RoleSource;
    /** The role this one reads on and the contrast it needs there. */
    readonly reading: Reading | undefined;
    /** The contrast the best label on this role needs, for solid roles carrying text. */
    readonly labelled: Floor | undefined;

    /** Create a role. */
    constructor(source: RoleSource, reading?: Reading, labelled?: Floor) {
        this.source = source;
        this.reading = reading;
        this.labelled = labelled;
    }

    /** Replace the color source, keeping what the role reads on and what its label needs. */
    override(override: RoleOverride): Role {
        return new Role(sourceOf(override), this.reading, this.labelled);
    }
}

/** Read an override as the role source it names. */
function sourceOf(override: RoleOverride): RoleSource {
    // a palette's tone, at its opacity
    if ("palette" in override && "lightness" in override) {
        return { kind: "tone", ...override };
    }
    // a palette's seed
    else if ("palette" in override) {
        return { kind: "solid", palette: override.palette };
    }
    // another role moved in lightness, at its opacity
    else if ("from" in override) {
        return { kind: "shift", ...override };
    }

    // explicit colors, at their opacity
    return { kind: "color", ...override };
}

/** The color roles of a theme by name. */
export type Roles = Readonly<Record<RoleName, Role>>;

/** The colors of a theme's roles in one appearance at one contrast level, each resolved once. */
export class Resolution {
    /** The roles. */
    readonly #roles: Roles;
    /** The palettes the roles read. */
    readonly #palettes: Palettes;
    /** The appearance. */
    readonly scheme: ColorScheme;
    /** The contrast level from 0, the standard floors, to 1, the most. */
    readonly level: number;
    /** The colors resolved so far. */
    readonly #colors = new Map<RoleName, string>();
    /** The colors resolved so far, read once from their hex form. */
    readonly #shades = new Map<RoleName, Color>();
    /** The roles being resolved, which a role must not read through again. */
    readonly #resolving = new Set<RoleName>();

    /** Create the resolution of one appearance and level. */
    constructor(roles: Roles, palettes: Palettes, scheme: ColorScheme, level: number) {
        // set what every color resolves from
        this.#roles = roles;
        this.#palettes = palettes;
        this.scheme = scheme;
        this.level = level;
    }

    /** Resolve a role's color, read from its hex form once. */
    #shade(name: RoleName): Color {
        // reuse the color read before
        const known = this.#shades.get(name);
        if (known !== undefined) {
            return known;
        }
        const shade = Color.parse(this.color(name));
        this.#shades.set(name, shade);

        return shade;
    }

    /** Resolve a role's color. */
    color(name: RoleName): string {
        // reuse a resolved color and refuse a role reading through itself
        const known = this.#colors.get(name);
        if (known !== undefined) {
            return known;
        }
        if (this.#resolving.has(name)) {
            throw new RangeError(`role '${name}' refers to itself`);
        }

        // resolve the role once
        this.#resolving.add(name);
        const color = this.#resolve(this.#roles[name]);
        this.#resolving.delete(name);
        this.#colors.set(name, color);

        return color;
    }

    /** Measure a role's contrast on a role it reads on, the first by default, as a magnitude. */
    contrast(name: RoleName, measure: ContrastMeasure, on?: RoleName): number {
        // require the role it reads on
        const reading = this.#roles[name].reading;
        const ground = on ?? reading?.on[0];
        if (ground === undefined) {
            throw new RangeError(`role '${name}' has no background role`);
        }

        // measure a translucent role blended over the role it reads on
        const background = this.#shade(ground);
        const blended = Color.parse(this.color(name)).composite(background);
        const shown = Color.parse(blended.toString("hex"));

        return Math.abs(shown.contrast(background, measure));
    }

    /** Read a floor at the level. */
    floor(contrast: Floor): number {
        return contrast.standard + this.level * (contrast.more - contrast.standard);
    }

    /** Pick the label that reads best on a background. */
    label(palette: Palette, background: Color): Color {
        // measure each candidate on the background and take the strongest
        const dark = TEXT_LIGHTNESS.light;
        const candidates = [WHITE, palette.tone(dark), this.#palettes.base.tone(dark)];
        const reading = (candidate: Color) => Math.abs(candidate.contrast(background, "apca"));

        // prefer the candidates at or above the label ratio, where any are
        const legible = candidates.filter(
            (candidate) => candidate.contrast(background, "wcag") >= LABEL_RATIO,
        );

        return (legible.length > 0 ? legible : candidates).reduce((best, candidate) =>
            reading(candidate) > reading(best) ? candidate : best,
        );
    }

    /** Resolve a role from its source. */
    #resolve(role: Role): string {
        const source = role.source;
        switch (source.kind) {
            case "shift": {
                // move the role's color in lightness, its chroma partly with it
                const [from, fromChroma, hue] = this.#shade(source.from).to("oklch").values;
                const lightness = from / 100 + source.lightness[this.scheme];
                const ratio = from === 0 ? 1 : lightness / (from / 100);
                const chroma = fromChroma * ratio ** CHROMA_EXPONENT;
                const shifted = new Color("oklch", [lightness * 100, chroma, hue]).toString("hex");

                return this.#translucent(shifted, source.alpha, role);
            }
            case "tone": {
                // start from the lightness and move away from the background it reads on
                const palette = this.#palettes[source.palette];
                const offset = source.lightness[this.scheme];
                const start =
                    source.from === undefined
                        ? offset
                        : Math.max(
                              this.#shade(source.from).to("oklch").values[0] / 100 + offset,
                              source.least ?? 0,
                          );

                // settle an opaque tone in lightness, a translucent one in opacity
                const share = source.chroma?.[this.scheme] ?? 1;
                return source.alpha === undefined
                    ? muted(palette.tone(this.#settle(palette, start, role)), share)
                    : this.#translucent(muted(palette.tone(start), share), source.alpha, role);
            }
            case "solid": {
                const palette = this.#palettes[source.palette];

                return palette.tone(this.#settle(palette, palette.lightness, role)).toString("hex");
            }
            case "label": {
                // pick among the candidates of the palette the background grows from
                const reading = role.reading;
                if (reading === undefined) {
                    throw new RangeError("a label role needs the role it reads on");
                }
                const [on] = reading.on;
                const under = this.#roles[on].source;
                const palette = this.#palettes["palette" in under ? under.palette : "base"];

                return this.label(palette, this.#shade(on)).toString("hex");
            }
            case "color": {
                // keep a declared color at the standard level, raising its contrast above it
                const declared = source[this.scheme];
                if (source.alpha !== undefined) {
                    return this.#translucent(declared, source.alpha, role);
                } else if (this.level === 0) {
                    return declared;
                }
                const palette = Palette.of(declared);

                return palette.tone(this.#settle(palette, palette.lightness, role)).toString("hex");
            }
        }
    }

    /** Apply an opacity to a color. */
    #translucent(color: string, alpha: Alpha | undefined, role: Role): string {
        // return an opaque color, and a translucent one reading on nothing, as they are
        const reading = role.reading;
        if (alpha === undefined) {
            return color;
        }
        const opacity = typeof alpha === "number" ? alpha : alpha[this.scheme];
        if (reading === undefined) {
            return translucent(color, opacity);
        }

        // find the least opacity at or above the declared one whose blend reads at the floor on every ground
        const grounds = reading.on.map((on) => this.#shade(on));
        const floor = this.floor(reading.contrast);
        const reads = (candidate: number) =>
            grounds.every((ground) => {
                // blend the quantized color over the ground, quantized as a page shows it
                const blended = Color.parse(translucent(color, candidate)).composite(ground);
                const shown = Color.parse(blended.toString("hex"));

                return Math.abs(shown.contrast(ground, "apca")) >= floor;
            });
        let low = opacity;
        let high = 1;
        if (reads(low) || !reads(high)) {
            return translucent(color, reads(low) ? low : high);
        }
        for (let step = 0; step < OPACITY_STEPS; step += 1) {
            const middle = (low + high) / 2;
            [low, high] = reads(middle) ? [low, middle] : [middle, high];
        }

        return translucent(color, high);
    }

    /** Report whether a color's best label reads on it at a floor and at the label ratio. */
    #isLabelled(palette: Palette, color: Color, floor: Floor): boolean {
        const best = this.label(palette, color);

        return (
            Math.abs(best.contrast(color, "apca")) >= this.floor(floor) &&
            best.contrast(color, "wcag") >= LABEL_RATIO
        );
    }

    /** Find the lightness nearest a start at which a role and its label read. */
    #settle(palette: Palette, start: number, role: Role): number {
        // require the role's reading on every ground and its label's at the level
        const { reading, labelled } = role;
        const grounds = (reading?.on ?? []).map((on) => this.#shade(on));
        const [background] = grounds;
        const passes = (color: Color) =>
            (reading === undefined ||
                grounds.every(
                    (ground) =>
                        Math.abs(color.contrast(ground, "apca")) >= this.floor(reading.contrast),
                )) &&
            (labelled === undefined || this.#isLabelled(palette, color, labelled));

        // move a solid toward its label's side, so a fill under white text deepens
        if (background === undefined || role.source.kind === "solid") {
            const seed = palette.tone(start);
            const ink = palette.tone(TEXT_LIGHTNESS.light);
            const isUnderWhite =
                Math.abs(WHITE.contrast(seed, "apca")) >= Math.abs(ink.contrast(seed, "apca"));
            const [first, second] = isUnderWhite
                ? (["darker", "lighter"] as const)
                : (["lighter", "darker"] as const);

            return (
                palette.nearest(start, passes, first) ??
                palette.nearest(start, passes, second) ??
                start
            );
        }
        const isLighter = start >= background.to("oklch").values[0] / 100;

        return (
            palette.nearest(start, passes, isLighter ? "lighter" : "darker") ?? (isLighter ? 1 : 0)
        );
    }
}

/** The surfaces text reads on, from the page up. */
const SURFACES = ["background", "card", "popover"] as const satisfies readonly RoleName[];

/** The color roles every theme starts from. */
export const COLOR_ROLES: Roles = {
    // surfaces from the page up
    background: tone("base", BACKGROUND_LIGHTNESS),
    card: shift("background", CARD_OFFSET),
    popover: shift("background", POPOVER_OFFSET),
    sidebar: shift("background", SIDEBAR_OFFSET),

    // text on every surface
    foreground: readable("base", TEXT_LIGHTNESS, SURFACES, BODY_CONTRAST),
    mutedForeground: readable("base", MUTED_LIGHTNESS, [...SURFACES, "sidebar"], CONTENT_CONTRAST),

    // text on a foreground fill, such as a tooltip's
    inverse: readable("base", BACKGROUND_LIGHTNESS, ["foreground"], BODY_CONTRAST),

    // quiet fills, state layers of the text color for hover and selection, and the hue
    //  over selected text
    muted: shift("foreground", SAME, MUTED_ALPHA),
    hover: shift("foreground", SAME, HOVER_ALPHA),
    selected: shift("foreground", SAME, SELECTED_ALPHA),
    highlight: shift("solid", SAME, HIGHLIGHT_ALPHA),

    // lines
    border: line(LINE_ALPHA),
    input: line(INPUT_ALPHA),
    ring: readable("hue", { light: 0.736, dark: 0.532 }, ["background"], GRAPHIC_CONTRAST),

    // overlays
    scrim: shift("foreground", SCRIM_OFFSET, SCRIM_ALPHA),

    // the hue as a fill, a tint, text and marks, and itself
    solid: solid("hue"),
    label: label("solid"),
    tint: tone("hue", TINT_OFFSET, {
        from: "background",
        least: TINT_LEAST,
        chroma: TINT_CHROMA,
    }),
    tintText: readable("hue", TINT_TEXT_LIGHTNESS, ["tint"], BODY_CONTRAST),
    text: readable("hue", MUTED_LIGHTNESS, SURFACES, CONTENT_CONTRAST),
    mark: mark("hue"),
    seed: new Role({ kind: "solid", palette: "hue" }),
};

/** A role moving another role's color in lightness, at an opacity when given. */
function shift(from: RoleName, lightness: Lightness, alpha?: Alpha): Role {
    return new Role(
        alpha === undefined
            ? { kind: "shift", from, lightness }
            : { kind: "shift", from, lightness, alpha },
    );
}

/** A line in the text color at an opacity, which shows on every surface. */
function line(alpha: Alpha): Role {
    return new Role(
        { kind: "shift", from: "foreground", lightness: SAME, alpha },
        { on: SURFACES, contrast: LINE_CONTRAST },
    );
}

/** A role reading a palette's tone at a lightness. */
function tone(
    palette: PaletteName,
    lightness: Lightness,
    placement: { from?: RoleName; least?: number; chroma?: Lightness; alpha?: Alpha } = {},
): Role {
    return new Role({ kind: "tone", palette, lightness, ...placement });
}

/** A role reading a palette's tone that reads on roles at a contrast. */
function readable(palette: PaletteName, lightness: Lightness, on: Grounds, contrast: Floor): Role {
    return new Role({ kind: "tone", palette, lightness }, { on, contrast });
}

/** A solid role carrying a label at label contrast. */
function solid(palette: PaletteName): Role {
    return new Role({ kind: "solid", palette }, undefined, LABEL_CONTRAST);
}

/** A label role on a solid role, needing label contrast. */
function label(on: RoleName): Role {
    return new Role({ kind: "label" }, { on: [on], contrast: LABEL_CONTRAST });
}

/** A palette's seed as a graphic standing out from the background, such as a chart's line. */
function mark(palette: PaletteName): Role {
    return new Role({ kind: "solid", palette }, { on: ["background"], contrast: GRAPHIC_CONTRAST });
}

/** Scale a color's OKLCH chroma by a share, as a hex color. */
function muted(color: Color, share: number): string {
    const [lightness, chroma, hue] = color.to("oklch").values;

    return new Color("oklch", [lightness, chroma * share, hue]).toString("hex");
}

/** Give a hex color an opacity from 0 to 1, as eight hex digits. */
function translucent(hex: string, alpha: number): string {
    return Color.parse(hex).with("alpha", alpha).toString("hex");
}
