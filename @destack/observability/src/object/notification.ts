import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { alert } from "./alert.ts";
import { issue } from "./issue.ts";

/** An alert of a rule the recipient follows fires. */
export const alertFiring = defineNotification({
    name: "alertFiring",
    title: t.context("title")`Alerts`,
    description: t`An alert rule you follow fires.`,
    icon: "triangle-exclamation-point",
    interruption: "timeSensitive",
    content: { title: t`${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# alert", other: "# alerts" })}`,
    on: {
        object: alert,
        when: { field: "notified", is: "firing" },
        audience: { kind: "subscribers", level: "participating", via: ["rule"] },
    },
});

/** A firing alert of a rule the recipient follows resolves. */
export const alertResolved = defineNotification({
    name: "alertResolved",
    title: t.context("title")`Resolved alerts`,
    description: t`An alert of a rule you follow resolves.`,
    icon: "circle-check",
    interruption: "passive",
    content: { title: t`Resolved: ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# alert", other: "# alerts" })} resolved`,
    on: {
        object: alert,
        when: { field: "notified", is: "resolved" },
        audience: { kind: "subscribers", level: "participating", via: ["rule"] },
    },
});

/** A resolved issue the recipient follows fails again. */
export const issueRegressed = defineNotification({
    name: "issueRegressed",
    title: t.context("title")`Regressions`,
    description: t`An issue you follow fails again after its resolution.`,
    icon: "bug",
    interruption: "active",
    content: { title: t`Regressed: ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# issue", other: "# issues" })} regressed`,
    on: {
        object: issue,
        when: { field: "status", is: "regressed" },
        audience: { kind: "subscribers", level: "participating", via: [] },
    },
});

/** Someone resolves an issue the recipient follows. */
export const issueResolved = defineNotification({
    name: "issueResolved",
    title: t.context("title")`Resolutions`,
    description: t`Someone resolves an issue you follow.`,
    icon: "circle-check",
    interruption: "passive",
    content: { title: t`Resolved: ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# issue", other: "# issues" })} resolved`,
    on: {
        object: issue,
        when: { field: "status", is: "resolved" },
        audience: { kind: "subscribers", level: "participating", via: [] },
    },
});
