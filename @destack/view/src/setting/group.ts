import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

/** The settings of how apps look. */
export const lookGroup = defineSettingGroup({
    name: "look",
    title: t.context("title")`Look`,
    page: "display",
});

/** The settings of how easily a person reads. */
export const readingGroup = defineSettingGroup({
    name: "reading",
    title: t.context("title")`Reading`,
    keywords: t.context("label")`accessibility`,
    page: "display",
});

/** The settings of what opens at start. */
export const openingGroup = defineSettingGroup({
    name: "opening",
    title: t.context("title")`Opening`,
    page: "display",
});

/** The settings of shortcuts. */
export const keyboardGroup = defineSettingGroup({
    name: "keyboard",
    title: t.context("title")`Keyboard`,
    page: "keyboard",
});

/** What views remember of a person's use. */
export const memoryGroup = defineSettingGroup({
    name: "memory",
    title: t.context("title")`Memory`,
});
