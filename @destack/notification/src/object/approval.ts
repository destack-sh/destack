import { argument, plural, t } from "@destack/locale";
import { approval } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** Someone asks for the recipient's approval, until one of the asked decides. */
export const approvals = defineNotification({
    name: "approval",
    title: t.context("title")`Approvals`,
    description: t`Someone asks you to approve something.`,
    icon: "stamp",
    interruption: "active",
    content: { title: t`${argument("actor")} asks you to approve ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# approval", other: "# approvals" })}`,
    while: {
        object: "any",
        rows: { object: approval, where: { state: "requested" } },
        audience: { kind: "rows", permission: "decide", reason: "requested" },
    },
});
