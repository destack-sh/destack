import { Keybindings } from "@destack/object";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { PaletteSources } from "./entry.ts";
import { Shortcut, t } from "@destack/locale";
import { keyboardGroup, searchGroup } from "../setting/group.ts";

/** The key combination that opens the command palette from anywhere. */
export const shortcut = defineSetting({
    name: "palette.shortcut",
    group: keyboardGroup,
    title: t.context("title")`Command palette shortcut`,
    description: t`Opens the palette even when Destack is in the background.`,
    schema: Shortcut,
    default: "alt+space",
    scope: "user",
    overrides: ["device"],
    apply: "restart",
});

/** The key combinations that run actions, by action, merged key by key from every scope. */
export const keybindings = defineSetting({
    name: "keybindings",
    group: keyboardGroup,
    title: t.context("title")`Shortcuts`,
    schema: Keybindings,
    default: {},
    scope: "user",
    overrides: ["device"],
    merge: "key",
});

/** The sources the command palette offers, by source, merged key by key from every scope. */
export const sources = defineSetting({
    name: "palette.sources",
    group: searchGroup,
    title: t.context("title")`Results`,
    description: t`What the command palette searches.`,
    schema: PaletteSources,
    default: {},
    scope: "user",
    overrides: ["device"],
    merge: "key",
});

/** One entry's uses in a palette: how often and when it last ran. */
export const PaletteUse = schema.object({
    /** The entry's id. */
    id: schema.string().min(1),
    /** How often it ran. */
    count: schema.number().int().positive(),
    /** When it last ran, in milliseconds since the epoch. */
    last: schema.number(),
});

/** One entry's uses in a palette. */
export type PaletteUse = schema.Infer<typeof PaletteUse>;

/** The entries a person ran in each palette, by the palette's key, the most frecent first. */
export const recents = defineSetting({
    name: "palette.recents",
    group: searchGroup,
    isHidden: true,
    title: t.context("title")`Command palette recents`,
    description: t`The commands you ran in each palette, which rank first.`,
    schema: schema.record(schema.string(), schema.array(PaletteUse)),
    default: {},
    scope: "user",
    apply: "immediate",
});
