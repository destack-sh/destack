import { KeybindingKey } from "@destack/object";
import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { PaletteSource } from "./entry.ts";
import { Shortcut, t } from "@destack/locale";

/** The key combination that opens the command palette from anywhere. */
export const shortcut = defineSetting({
    name: "palette.shortcut",
    title: t`Command palette shortcut`,
    description: t`The key combination opening the command palette from anywhere.`,
    schema: Shortcut,
    default: "alt+space",
    scope: "user",
    overrides: ["device"],
    apply: "restart",
});

/** The key combinations that run actions, by action, merged key by key from every scope. */
export const keybindings = defineSetting({
    name: "keybindings",
    title: t.context("title")`Keybindings`,
    description: t`The key combinations running actions, by action and input values; null unbinds one.`,
    schema: schema.record(KeybindingKey, Shortcut.nullable()),
    default: {},
    scope: "user",
    overrides: ["device"],
    merge: "key",
});

/** The sources the command palette offers, by source, merged key by key from every scope. */
export const sources = defineSetting({
    name: "palette.sources",
    title: t`Command palette sources`,
    description: t`Whether the command palette offers each source: windows, spaces, recent objects, and each package's commands and views by package; false turns one off.`,
    schema: schema.partialRecord(PaletteSource, schema.boolean()),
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
    title: t`Command palette recents`,
    description: t`The commands you ran in each palette, which rank first.`,
    schema: schema.record(schema.string(), schema.array(PaletteUse)),
    default: {},
    scope: "user",
    apply: "immediate",
});
