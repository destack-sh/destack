import { t } from "@destack/locale";
import { defineAction, definePlaceKey } from "@destack/object";
import { schema } from "@destack/schema";
import { items } from "../action/action.ts";

/** The pane whose bar a person is on, by its id. */
export const currentPane = definePlaceKey({ name: "pane", schema: schema.string() });

/** Open the selected tab again in a pane on the right. */
export const splitRight = defineAction({
    name: "pane.splitRight",
    title: t.context("action")`Split right`,
    icon: "columns-2-plus-right",
    category: t.context("title")`Panes`,
    keybinding: "mod+\\",
    focus: "any",
    input: { items: items.exactOptional() },
});

/** Open the selected tab again in a pane below. */
export const splitDown = defineAction({
    name: "pane.splitDown",
    title: t.context("action")`Split down`,
    icon: "rows-2-plus-bottom",
    category: t.context("title")`Panes`,
    keybinding: "mod+|",
    focus: "any",
    input: { items: items.exactOptional() },
});

/** Move a tab to another pane, or to one of its own. */
export const moveTabTo = defineAction({
    name: "pane.moveTabTo",
    title: t.context("action")`Move to…`,
    icon: "tab-arrow-right",
    category: t.context("title")`Panes`,
    input: { items: items.exactOptional(), place: schema.string() },
});

/** Float the selected tab over the panes. */
export const floatTab = defineAction({
    name: "pane.floatTab",
    title: t.context("action")`Float`,
    icon: "picture-in-picture-2",
    category: t.context("title")`Panes`,
    input: { items: items.exactOptional() },
});

/** Move the selected tab to a window of its own. */
export const openWindow = defineAction({
    name: "pane.openWindow",
    title: t`Move to a new window`,
    icon: "app-window",
    category: t.context("title")`Panes`,
    input: { items: items.exactOptional() },
});

/** Put a floating pane beside the others. */
export const dockPane = defineAction({
    name: "pane.dockPane",
    title: t.context("action")`Dock`,
    icon: "panel-bottom",
    category: t.context("title")`Panes`,
    input: { pane: currentPane.exactOptional() },
});

/** Go to the pane on the left. */
export const focusPaneLeft = defineAction({
    name: "pane.focusLeft",
    title: t`Go to the pane on the left`,
    icon: "arrow-left",
    category: t.context("title")`Panes`,
    keybinding: "mod+alt+shift+left",
    focus: "any",
});

/** Go to the pane on the right. */
export const focusPaneRight = defineAction({
    name: "pane.focusRight",
    title: t`Go to the pane on the right`,
    icon: "arrow-right",
    category: t.context("title")`Panes`,
    keybinding: "mod+alt+shift+right",
    focus: "any",
});

/** Go to the pane above. */
export const focusPaneUp = defineAction({
    name: "pane.focusUp",
    title: t`Go to the pane above`,
    icon: "arrow-up",
    category: t.context("title")`Panes`,
    keybinding: "mod+alt+shift+up",
    focus: "any",
});

/** Go to the pane below. */
export const focusPaneDown = defineAction({
    name: "pane.focusDown",
    title: t`Go to the pane below`,
    icon: "arrow-down",
    category: t.context("title")`Panes`,
    keybinding: "mod+alt+shift+down",
    focus: "any",
});

/** Cover the other panes with one, or uncover them. */
export const maximizePane = defineAction({
    name: "pane.maximize",
    title: t`Maximize the pane`,
    icon: "maximize-2",
    category: t.context("title")`Panes`,
    keybinding: "mod+shift+enter",
    focus: "any",
    input: { pane: currentPane.exactOptional() },
});

/** Close a pane with every tab in it. */
export const closePane = defineAction({
    name: "pane.close",
    title: t`Close the pane`,
    icon: "x",
    category: t.context("title")`Panes`,
    input: { pane: currentPane.exactOptional() },
});

/** Keep panes open once their last tab leaves, or close them. */
export const keepEmptyPanes = defineAction({
    name: "pane.keepEmpty",
    title: t`Show empty panes`,
    icon: "square-dashed",
    category: t.context("title")`Panes`,
    input: { pane: currentPane.exactOptional() },
});

/** Give the panes even sizes. */
export const evenPanes = defineAction({
    name: "pane.even",
    title: t`Even out the panes`,
    icon: "columns-2",
    category: t.context("title")`Panes`,
    input: { pane: currentPane.exactOptional() },
});
