import { t } from "@destack/locale";
import { defineAction, definePlaceKey } from "@destack/object";
import { schema } from "@destack/schema";
import { DIRECTIONS, MOVE } from "../action/index.ts";
import { screenWidgets } from "@destack/view/declare";

/** The screen that an action changes, by name. */
export const currentScreen = definePlaceKey({ name: "screen", schema: schema.string().min(1) });

/** Pick a widget for a free area of a screen. */
export const addWidget = defineAction({
    name: "screen.widget.add",
    title: t.context("action")`Add widget`,
    icon: "plus",
    category: t.context("title")`Screen`,
    input: { screen: currentScreen },
});

/** Arrange the widgets of a screen. */
export const editScreen = defineAction({
    name: "screen.edit",
    title: t.context("action")`Edit screen`,
    icon: "layout-dashboard",
    category: t.context("title")`Screen`,
    input: { screen: currentScreen },
});

/** Show the settings of a widget in the inspector. */
export const openWidgetSettings = defineAction({
    name: "screen.widget.settings",
    title: t.context("action")`Settings`,
    icon: "settings-2",
    category: t.context("title")`Screen`,
    input: { widgets: screenWidgets },
});

/** Frame widgets as cards, or set them on the page itself. */
export const frameWidgets = defineAction({
    name: "screen.widget.frame",
    title: t.context("action")`Frame`,
    icon: "square",
    category: t.context("title")`Screen`,
    input: { widgets: screenWidgets },
});

/** Move widgets by one cell. */
export const moveWidgets = defineAction({
    name: "screen.widget.move",
    title: t.context("action")`Move`,
    icon: "move",
    summary: MOVE,
    category: t.context("title")`Screen`,
    keybinding: [
        { keys: "up", input: { direction: "up" } },
        { keys: "down", input: { direction: "down" } },
        { keys: "left", input: { direction: "left" } },
        { keys: "right", input: { direction: "right" } },
    ],
    input: { widgets: screenWidgets, direction: DIRECTIONS },
});

/** Remove widgets from the screen a person arranges. */
export const removeWidgets = defineAction({
    name: "screen.widget.remove",
    title: t.context("action")`Remove`,
    icon: "trash-2",
    category: t.context("title")`Screen`,
    keybinding: { key: ["delete", "backspace"], mac: ["delete", "backspace"] },
    isRemoval: true,
    input: { widgets: screenWidgets },
});
