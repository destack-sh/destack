import { argument, plural, t } from "@destack/locale";
import { reaction } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** People react to something the recipient created. */
export const reactions = defineNotification({
    name: "reaction",
    title: t.context("title")`Reactions`,
    description: t`Someone reacts to something you wrote.`,
    icon: "smile",
    interruption: "silent",
    content: { title: t`${argument("actor")} reacted to you in ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# reaction", other: "# reactions" })}`,
    while: {
        object: "any",
        rows: { object: reaction, emoji: "emoji" },
        audience: { kind: "creator" },
    },
});
