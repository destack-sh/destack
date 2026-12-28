import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** Someone changes an object the recipient follows with all activity. */
export const change = defineNotification({
    name: "change",
    title: t.context("title")`Changes`,
    description: t`Someone edits something you follow.`,
    icon: "pencil",
    interruption: "passive",
    content: {
        title: t`${argument("actor")} edited ${argument("title")}`,
    },
    summary: t`${plural(argument("count"), { one: "# change", other: "# changes" })}`,
    on: { object: "any", when: "update", audience: { kind: "subscribers", level: "all", via: [] } },
});
