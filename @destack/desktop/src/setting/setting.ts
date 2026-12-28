import { schema } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { shortcut, start } from "@destack/view/setting";
import { t } from "@destack/locale";

/** The settings of when the desktop opens. */
export const openingGroup = defineSettingGroup({
    name: "opening",
    title: t.context("title")`Opening`,
    page: "display",
});

/** Whether the desktop opens at login on this computer. */
export const autostart = defineSetting({
    name: "autostart",
    group: openingGroup,
    title: t.context("title")`Open at login`,
    description: t`Applies only to this device.`,
    schema: schema.boolean(),
    default: true,
    scope: "device",
});

/** The settings of the desktop, beside the device's settings. */
export const DESKTOP_SETTINGS: readonly Setting[] = [start, shortcut, autostart];
