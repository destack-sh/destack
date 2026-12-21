import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

/** The settings of how apps look. */
export const displayGroup = defineSettingGroup({
    name: "display",
    title: t.context("title")`Display`,
    icon: "palette",
    color: "blue",
});

/** The settings of text size, contrast and motion. */
export const accessibilityGroup = defineSettingGroup({
    name: "accessibility",
    title: t.context("title")`Accessibility`,
    icon: "person-wheelchair-mobility",
    color: "cyan",
});

/** The settings of how views lay out. */
export const layoutGroup = defineSettingGroup({
    name: "layout",
    title: t.context("title")`Layout`,
    icon: "layout-dashboard",
    color: "purple",
});

/** The settings of what opens at start. */
export const generalGroup = defineSettingGroup({
    name: "general",
    title: t.context("title")`General`,
    icon: "settings",
    color: "gray",
});

/** The settings of shortcuts. */
export const keyboardGroup = defineSettingGroup({
    name: "keyboard",
    title: t.context("title")`Keyboard`,
    icon: "keyboard",
    color: "gray",
});

/** The settings of what the palette searches. */
export const searchGroup = defineSettingGroup({
    name: "search",
    title: t.context("title")`Search`,
    icon: "search",
    color: "gray",
});
