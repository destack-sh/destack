import { plural, argument, t } from "@destack/locale";
import { update } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** An update is posted on something the recipient takes part in. */
export const posted = defineNotification({
    name: "posted",
    title: t.context("title")`Updates`,
    description: t`Someone posts an update on something you take part in.`,
    interruption: "active",
    content: { title: t`${argument("actor")} posted an update on ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# update", other: "# updates" })}`,
    on: {
        object: update,
        when: "create",
        audience: { kind: "subscribers", level: "participating", via: ["parent"] },
    },
});
