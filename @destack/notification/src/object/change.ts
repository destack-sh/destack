import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** Someone changes an object the recipient follows with all activity. */
export const changed = defineNotification({
    name: "changed",
    title: t.context("title")`Changes`,
    description: t`Changes to things you follow.`,
    interruption: "passive",
    content: { title: t`${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# change", other: "# changes" })}`,
    on: { object: "any", when: "update", audience: { kind: "subscribers", level: "all", via: [] } },
});
