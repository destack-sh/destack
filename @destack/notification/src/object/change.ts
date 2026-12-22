import { argument, plural, select, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** Someone changes an object the recipient follows with all activity. */
export const change = defineNotification({
    name: "change",
    title: t.context("title")`Changes`,
    description: t`Changes to things you follow.`,
    icon: "pencil",
    interruption: "passive",
    content: {
        title: t`${argument("actor")} ${select(argument("change"), { renamed: "renamed", other: "changed" })} ${argument("title")}`,
    },
    summary: t`${plural(argument("count"), { one: "# change", other: "# changes" })}`,
    on: { object: "any", when: "update", audience: { kind: "subscribers", level: "all", via: [] } },
});
