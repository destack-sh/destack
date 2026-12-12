import { t } from "@destack/locale";
import { defineSettingGroup } from "@destack/setting/declare";

/** The settings of how a device signs in. */
export const signInGroup = defineSettingGroup({
    name: "signIn",
    title: t.context("title")`Sign-in`,
    icon: "key-round",
});

/** The settings of how you name spaces. */
export const spacesGroup = defineSettingGroup({
    name: "spaces",
    title: t.context("title")`Spaces`,
    icon: "at-sign",
});
