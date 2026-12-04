import { t } from "@destack/locale";
import { defineAction } from "@destack/object";

/** Show the sidebar, or hide it. */
export const toggleSidebar = defineAction({
    name: "sidebar.toggle",
    title: t.context("action")`Toggle sidebar`,
    category: t.context("title")`View`,
    keybinding: "mod+b",
});

/** Show the inspector across from the navigation, or hide it. */
export const toggleInspector = defineAction({
    name: "inspector.toggle",
    title: t.context("action")`Toggle inspector`,
    category: t.context("title")`View`,
    keybinding: "mod+alt+b",
});
