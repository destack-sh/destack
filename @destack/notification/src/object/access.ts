import { argument, plural, t } from "@destack/locale";
import { accessRequest, defineAction, selected } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** Share the selected requests' objects with who asks. */
export const approveAccess = defineAction({
    name: "accessRequest.approve",
    title: t.context("action")`Allow`,
    icon: "check",
    input: { requests: selected(accessRequest) },
    call: ({ requests }) => requests.prepare("approve", {}),
});

/** Refuse the selected requests for access. */
export const rejectAccess = defineAction({
    name: "accessRequest.reject",
    title: t.context("action")`Do not allow`,
    icon: "x",
    input: { requests: selected(accessRequest) },
    call: ({ requests }) => requests.prepare("reject", {}),
});

/** Someone wants access to an object the recipient shares, until it is answered. */
export const accessRequests = defineNotification({
    name: "accessRequest",
    title: t.context("title")`Access requests`,
    description: t`Someone wants access to something you share.`,
    icon: "lock",
    interruption: "active",
    content: { title: t`${argument("actor")} wants access to ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# access request", other: "# access requests" })}`,
    actions: [{ action: approveAccess }, { action: rejectAccess }],
    while: {
        object: accessRequest,
        where: { state: "open" },
        audience: { kind: "permission", permission: "decide", reason: "requested" },
    },
});
