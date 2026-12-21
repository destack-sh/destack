import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

/** The device sign-in settings. */
export const signInGroup = defineSettingGroup({
    name: "signIn",
    title: t.context("title")`Sign-in`,
    icon: "key-round",
    color: "green",
});

/** The space name settings. */
export const spacesGroup = defineSettingGroup({
    name: "spaces",
    title: t.context("title")`Spaces`,
    icon: "at-sign",
    color: "orange",
});
