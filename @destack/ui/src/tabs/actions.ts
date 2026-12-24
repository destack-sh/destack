import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { schema } from "@destack/schema";
import { items } from "../action/action.ts";

/** Open a new tab. */
export const newTab = defineAction({
    name: "tab.new",
    title: t.context("action")`New tab`,
    icon: "plus",
    category: t.context("title")`Tabs`,
    keybinding: "mod+t",
    focus: "any",
});

/** Close a tab. */
export const closeTab = defineAction({
    name: "tab.close",
    title: t.context("action")`Close`,
    icon: "tab-x",
    category: t.context("title")`Tabs`,
    keybinding: "mod+w",
    focus: "any",
    input: { items: items.exactOptional() },
});

/** Close every tab but one. */
export const closeOtherTabs = defineAction({
    name: "tab.closeOthers",
    title: t.context("action")`Close others`,
    icon: "tabs-minus",
    category: t.context("title")`Tabs`,
    input: { items: items.exactOptional() },
});

/** Close every tab after one. */
export const closeTabsAfter = defineAction({
    name: "tab.closeAfter",
    title: t`Close those after`,
    icon: "tabs-arrow-right",
    category: t.context("title")`Tabs`,
    input: { items: items.exactOptional() },
});

/** Close every tab. */
export const closeAllTabs = defineAction({
    name: "tab.closeAll",
    title: t.context("action")`Close all`,
    icon: "tabs-x",
    category: t.context("title")`Tabs`,
    input: { items: items.exactOptional() },
});

/** Open the tab closed last again. */
export const reopenTab = defineAction({
    name: "tab.reopen",
    title: t`Reopen closed tab`,
    icon: "tab-rotate-ccw",
    category: t.context("title")`Tabs`,
    keybinding: "mod+shift+t",
    focus: "any",
});

/** Select the next tab. */
export const nextTab = defineAction({
    name: "tab.next",
    title: t.context("action")`Next tab`,
    icon: "chevron-right",
    category: t.context("title")`Tabs`,
    keybinding: "mod+alt+right",
    focus: "any",
});

/** Select the previous tab. */
export const previousTab = defineAction({
    name: "tab.previous",
    title: t.context("action")`Previous tab`,
    icon: "chevron-left",
    category: t.context("title")`Tabs`,
    keybinding: "mod+alt+left",
    focus: "any",
});

/** Select a tab by its place. */
export const goToTab = defineAction({
    name: "tab.goTo",
    title: t`Go to tab…`,
    icon: "tab-search",
    category: t.context("title")`Tabs`,
    input: { tab: schema.string() },
});
