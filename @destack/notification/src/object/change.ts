import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineNotification } from "../declare/notification.ts";

/** What a change notice shows: the changed object's title. */
export const Change = schema.object({
    /** The changed object's title. */
    title: schema.string(),
});

/** Someone changes an object the recipient subscribes to, once per session of changes. */
export const changed = defineNotification({
    name: "changed",
    title: t.context("title")`Changes`,
    description: t`Changes to things you subscribe to.`,
    payload: Change,
    interruption: "passive",
    preference: { channels: ["desktop"], delivery: "immediate" },
    content: { title: t.context("option")`Changed`, body: t`${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# change", other: "# changes" })}`,
});
