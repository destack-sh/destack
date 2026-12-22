import { plural, argument, t } from "@destack/locale";
import { answer, comment } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** Reply in the notified comment's thread from a notification, typing the reply. */
const answerInThread = {
    action: answer,
    text: { placeholder: t.context("label")`Reply`, button: t.context("action")`Send` },
} as const;

/** A comment starts a thread on an object the recipient takes part in. */
export const thread = defineNotification({
    name: "thread",
    title: t.context("title")`Comments`,
    description: t`Someone comments on something you follow.`,
    icon: "message-square",
    interruption: "active",
    content: { title: t`${argument("actor")} commented on ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# comment", other: "# comments" })}`,
    actions: [answerInThread],
    on: {
        object: comment,
        when: { field: "thread", is: null },
        audience: { kind: "subscribers", level: "participating", via: ["parent"] },
    },
});

/** A comment replies in a thread the recipient takes part in. */
export const reply = defineNotification({
    name: "reply",
    title: t.context("title")`Replies`,
    description: t`Someone replies in a conversation you are in.`,
    icon: "reply",
    interruption: "active",
    content: { title: t`${argument("actor")} replied in ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# reply", other: "# replies" })}`,
    actions: [answerInThread],
    on: {
        object: comment,
        when: "create",
        audience: { kind: "subscribers", level: "participating", via: ["thread"] },
    },
});
