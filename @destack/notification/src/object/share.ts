import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** An object is shared with the recipient. */
export const share = defineNotification({
    name: "share",
    title: t.context("title")`Shared with you`,
    description: t`Someone shares something with you.`,
    icon: "user-plus",
    interruption: "active",
    content: { title: t`${argument("actor")} shared ${argument("title")} with you` },
    summary: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
    on: { object: "any", when: "grant", audience: { kind: "shared" } },
});
