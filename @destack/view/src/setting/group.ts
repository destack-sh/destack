import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

/** The settings of how apps look. */
export const displayGroup = defineSettingGroup({
    name: "display",
    title: t.context("title")`Display`,
    icon: "palette",
});

/** The settings of text size, contrast and motion. */
export const accessibilityGroup = defineSettingGroup({
    name: "accessibility",
    title: t.context("title")`Accessibility`,
    icon: "person-wheelchair-mobility",
});

/** The settings of how views lay out. */
export const layoutGroup = defineSettingGroup({
    name: "layout",
    title: t.context("title")`Layout`,
    icon: "layout-dashboard",
});

/** The settings of what opens at start. */
export const generalGroup = defineSettingGroup({
    name: "general",
    title: t.context("title")`General`,
    icon: "settings",
});

/** The settings of shortcuts. */
export const keyboardGroup = defineSettingGroup({
    name: "keyboard",
    title: t.context("title")`Keyboard`,
    icon: "keyboard",
});

/** The settings of what the palette searches. */
export const searchGroup = defineSettingGroup({
    name: "search",
    title: t.context("title")`Search`,
    icon: "search",
});
