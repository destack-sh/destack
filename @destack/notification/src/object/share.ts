import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** An object is shared with the recipient. */
export const shared = defineNotification({
    name: "shared",
    title: t.context("title")`Shares`,
    description: t`Someone shares something with you.`,
    interruption: "active",
    content: { title: t`${argument("actor")} shared ${argument("title")} with you` },
    summary: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
    on: { object: "any", when: "grant", audience: { kind: "shared" } },
});
