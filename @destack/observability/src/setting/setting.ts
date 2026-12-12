import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { t } from "@destack/locale";

/** The settings of telemetry and analytics. */
export const dataGroup = defineSettingGroup({
    name: "data",
    title: t.context("title")`Data`,
    icon: "database",
});

/** How many days a space's logs, spans and metric points stay. */
export const telemetryRetention = defineSetting({
    name: "telemetry.retention",
    group: dataGroup,
    title: t.context("title")`Log retention`,
    description: t`How many days to keep logs, traces and metrics.`,
    schema: schema.number().int().min(1).max(3650),
    default: 30,
    scope: "space",
});

/** How many days a space's visits and actions stay. */
export const analyticsRetention = defineSetting({
    name: "analytics.retention",
    group: dataGroup,
    title: t.context("title")`Analytics retention`,
    description: t`How many days to keep visits and actions.`,
    schema: schema.number().int().min(1).max(3650),
    default: 395,
    scope: "space",
});
