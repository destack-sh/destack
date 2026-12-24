import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Fold the start region away, or unfold it. */
export const toggleStart = defineAction({
    name: "start.toggle",
    title: t.context("action")`Toggle sidebar`,
    icon: "panel-left",
    category: t.context("title")`View`,
    keybinding: "mod+b",
    focus: "any",
});

/** Fold the end region away, or unfold it. */
export const toggleEnd = defineAction({
    name: "end.toggle",
    title: t.context("action")`Toggle inspector`,
    icon: "panel-right",
    category: t.context("title")`View`,
    keybinding: "mod+alt+b",
    focus: "any",
});
