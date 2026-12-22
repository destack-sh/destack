import { argument, plural, t } from "@destack/locale";
import { approval, defineAction, selected } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** Approve what the selected approvals ask for. */
export const approve = defineAction({
    name: "approval.approve",
    title: t.context("action")`Approve`,
    icon: "check",
    input: { approvals: selected(approval) },
    call: ({ approvals }) => approvals.prepare("approve", {}),
});

/** Reject what the selected approvals ask for. */
export const reject = defineAction({
    name: "approval.reject",
    title: t.context("action")`Reject`,
    icon: "x",
    input: { approvals: selected(approval) },
    call: ({ approvals }) => approvals.prepare("reject", {}),
});

/** Someone asks for the recipient's approval, until one of the asked decides. */
export const approvals = defineNotification({
    name: "approval",
    title: t.context("title")`Approvals`,
    description: t`Someone asks you to approve something.`,
    icon: "stamp",
    interruption: "active",
    content: { title: t`${argument("actor")} asks you to approve ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# approval", other: "# approvals" })}`,
    actions: [{ action: approve }, { action: reject }],
    while: {
        object: "any",
        rows: { object: approval, where: { state: "requested" } },
        audience: { kind: "rows", permission: "decide", reason: "requested" },
    },
});
