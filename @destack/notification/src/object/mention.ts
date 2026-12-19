import { plural, argument, t } from "@destack/locale";
import { defineNotification } from "../declare/notification.ts";

/** A text starts to mention the recipient. */
export const mentioned = defineNotification({
    name: "mentioned",
    title: t.context("title")`Mentions`,
    description: t`Someone mentions you.`,
    interruption: "active",
    content: { title: t`${argument("actor")} mentioned you in ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# mention", other: "# mentions" })}`,
    on: { object: "any", when: "change", audience: { kind: "mentioned" } },
});
