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

/** Submit the form or message the person writes, from any of its fields. */
export const submit = defineAction({
    name: "submit",
    title: t.context("action")`Submit`,
    icon: "arrow-up",
    category: t.context("title")`Edit`,
    keybinding: "mod+enter",
    focus: "any",
});

/** Go back to the page before. */
export const back = defineAction({
    name: "back",
    title: t.context("action")`Back`,
    icon: "arrow-left",
    focus: "any",
});

/** Go forward to the page the person went back from. */
export const forward = defineAction({
    name: "forward",
    title: t.context("action")`Forward`,
    icon: "arrow-right",
    focus: "any",
});

/** Reload the page, taking the build its origin serves now. */
export const reload = defineAction({
    name: "reload",
    title: t.context("action")`Reload`,
    icon: "refresh-cw",
    focus: "any",
});

/** Open the command palette over the page, from anywhere in it. */
export const palette = defineAction({
    name: "palette",
    title: t.context("action")`Command palette`,
    category: t.context("title")`Navigation`,
    icon: "command",
    keybinding: "mod+k",
    focus: "any",
});
