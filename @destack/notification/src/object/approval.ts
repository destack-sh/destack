import { argument, plural, t } from "@destack/locale";
import { approval } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** Someone asks for the recipient's approval, until one of the asked decides. */
export const approvals = defineNotification({
    name: "approval",
    title: t.context("title")`Needs your OK`,
    description: t`Someone needs your OK.`,
    icon: "stamp",
    interruption: "active",
    content: { title: t`${argument("actor")} needs your OK for ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# thing needs your OK", other: "# things need your OK" })}`,
    while: {
        object: "any",
        rows: { object: approval, where: { state: "requested" } },
        audience: { kind: "rows", permission: "decide", reason: "requested" },
    },
});
