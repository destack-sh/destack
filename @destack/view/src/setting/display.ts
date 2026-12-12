import { DeclarationReference } from "@destack/package/declare";
import type { SettingSelection } from "@destack/setting";
import { defineSetting, type SettingDefinition } from "@destack/setting/declare";
import type { DeviceSettingValue, SettingValue } from "@destack/setting/object";
import {
    Accent,
    Appearance,
    Contrast,
    DEFAULT_DISPLAY,
    Density,
    Motion,
    type Display,
    TextSize,
    ThemeDefinition,
    Typeface,
} from "@destack/theme";
import { t } from "@destack/locale";
import { Hue } from "@destack/style";
import { accessibilityGroup, appearanceGroup } from "./group.ts";

/** Where a display preference lives: the person's, or a device's own, applied at once. */
const PREFERENCE = {
    scope: "user",
    overrides: ["device"],
    apply: "immediate",
} satisfies Pick<SettingDefinition, "scope" | "overrides" | "apply">;

/** The appearance a person selects. */
export const appearance = defineSetting({
    name: "appearance",
    group: appearanceGroup,
    title: t.context("title")`Mode`,
    schema: Appearance,
    choices: {
        system: { title: t.context("option")`System`, icon: "monitor" },
        light: { title: t.context("option")`Light`, icon: "sun" },
        dark: { title: t.context("option")`Dark`, icon: "moon" },
    },
    default: "system",
    ...PREFERENCE,
});

/** The text size a person reads at. */
export const textSize = defineSetting({
    name: "textSize",
    group: accessibilityGroup,
    title: t.context("title")`Text size`,
    schema: TextSize,
    choices: {
        xSmall: { title: t.context("option")`Extra small` },
        small: { title: t.context("option")`Small` },
        medium: { title: t.context("option")`Medium` },
        large: { title: t.context("option")`Large` },
        xLarge: { title: t.context("option")`Extra large` },
        xxLarge: { title: t.context("option")`Huge` },
        xxxLarge: { title: t.context("option")`Largest` },
    },
    default: DEFAULT_DISPLAY.textSize,
    ...PREFERENCE,
});

/** How tightly a person packs controls and content. */
export const density = defineSetting({
    name: "density",
    group: appearanceGroup,
    title: t.context("title")`Density`,
    description: t`How much fits on the screen.`,
    schema: Density.nullable(),
    choices: {
        compact: { title: t.context("option")`Compact` },
        regular: { title: t.context("option")`Regular` },
        spacious: { title: t.context("option")`Spacious` },
    },
    none: t.context("option")`Theme default`,
    default: DEFAULT_DISPLAY.density,
    ...PREFERENCE,
});

/** The contrast a person reads at. */
export const contrast = defineSetting({
    name: "contrast",
    group: accessibilityGroup,
    title: t.context("title")`Contrast`,
    description: t`Make text and lines stand out more.`,
    schema: Contrast,
    choices: {
        system: { title: t.context("option")`System` },
        standard: { title: t.context("option")`Standard` },
        more: { title: t.context("option")`More` },
    },
    default: DEFAULT_DISPLAY.contrast,
    ...PREFERENCE,
});

/** The motion a person sees. */
export const motion = defineSetting({
    name: "motion",
    group: accessibilityGroup,
    title: t.context("title")`Motion`,
    description: t`How much moves on the screen.`,
    schema: Motion,
    choices: {
        system: { title: t.context("option")`System` },
        full: { title: t.context("option")`Full` },
        reduced: { title: t.context("option")`Reduced` },
    },
    default: DEFAULT_DISPLAY.motion,
    ...PREFERENCE,
});

/** The theme a person sees in every app, whole, or null for Destack's. */
export const theme = defineSetting({
    name: "theme",
    group: appearanceGroup,
    title: t.context("title")`Theme`,
    schema: ThemeDefinition.nullable(),
    default: null,
    ...PREFERENCE,
});

/** The accent a person selects over their theme's. */
export const accent = defineSetting({
    name: "accent",
    group: appearanceGroup,
    title: t.context("title")`Accent color`,
    schema: Accent.nullable(),
    // NOTE #Incomplete: a person picks a hue alone, as the swatches offer no custom color yet
    choices: Hue.choices,
    none: t.context("option")`Theme default`,
    default: DEFAULT_DISPLAY.accent,
    ...PREFERENCE,
});

/** The interface typeface a person reads in over their theme's. */
export const typeface = defineSetting({
    name: "typeface",
    group: appearanceGroup,
    title: t.context("title")`Font`,
    schema: Typeface.nullable(),
    choices: {
        plex: { title: t.context("option")`IBM Plex Sans` },
        inter: { title: t.context("option")`Inter` },
        system: { title: t.context("option")`System` },
        atkinson: { title: t.context("option")`Atkinson Hyperlegible` },
        newsreader: { title: t.context("option")`Newsreader` },
        plexMono: { title: t.context("option")`IBM Plex Mono` },
    },
    none: t.context("option")`Theme default`,
    default: DEFAULT_DISPLAY.typeface,
    ...PREFERENCE,
});

/** The settings a person's display comes from. */
export const DISPLAY_SETTINGS: readonly DeclarationReference[] = [
    appearance,
    accent,
    contrast,
    density,
    motion,
    textSize,
    theme,
    typeface,
].map((setting) => setting.reference);

/** Resolve the display of a selection from the values along its scope chain and on its device. */
export function resolveDisplay(
    selection: SettingSelection,
    values: readonly SettingValue[],
    chain: readonly string[],
    device: readonly DeviceSettingValue[],
): Display {
    return {
        appearance: appearance.resolve(selection, values, chain, device).value,
        accent: accent.resolve(selection, values, chain, device).value,
        contrast: contrast.resolve(selection, values, chain, device).value,
        density: density.resolve(selection, values, chain, device).value,
        motion: motion.resolve(selection, values, chain, device).value,
        textSize: textSize.resolve(selection, values, chain, device).value,
        typeface: typeface.resolve(selection, values, chain, device).value,
    };
}
