import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Undo the person's newest change across the page's scopes. */
export const undo = defineAction({
    name: "undo",
    title: t.context("action")`Undo`,
    icon: "undo-2",
    category: t.context("title")`Edit`,
    keybinding: "mod+z",
});

/** Redo the person's newest undone change across the page's scopes. */
export const redo = defineAction({
    name: "redo",
    title: t.context("action")`Redo`,
    icon: "redo-2",
    category: t.context("title")`Edit`,
    keybinding: "mod+shift+z",
});

/** Open the command palette over the page, from anywhere in it. */
export const palette = defineAction({
    name: "palette",
    title: t.context("action")`Command palette`,
    icon: "command",
    keybinding: "mod+k",
    focus: "any",
});
