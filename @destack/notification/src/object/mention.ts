import { plural, argument, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** A text starts to mention the recipient. */
export const mention = defineNotification({
    name: "mention",
    title: t.context("title")`Mentions`,
    description: t`Someone mentions you.`,
    icon: "at-sign",
    interruption: "active",
    content: { title: t`${argument("actor")} mentioned you in ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# mention", other: "# mentions" })}`,
    on: { object: "any", when: "change", audience: { kind: "mentioned" } },
});
