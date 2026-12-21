import { schema } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { shortcut, start } from "@destack/view/setting";
import { t } from "@destack/locale";

/** The settings of the desktop app. */
export const desktopGroup = defineSettingGroup({
    name: "desktop",
    title: t.context("title")`Desktop`,
    icon: "monitor",
    color: "blue",
});

/** Whether the desktop opens at login on this computer. */
export const autostart = defineSetting({
    name: "autostart",
    group: desktopGroup,
    title: t.context("title")`Open at login`,
    schema: schema.boolean(),
    default: true,
    scope: "device",
});

/** The settings of the desktop, beside the device's settings. */
export const DESKTOP_SETTINGS: readonly Setting[] = [start, shortcut, autostart];
