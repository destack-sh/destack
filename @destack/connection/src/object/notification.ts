import { argument, plural, t } from "@destack/locale";
import { defineNotification } from "@destack/notification/declare";
import { connection } from "./connection.ts";

/** An account of the recipient needs a new sign-in, until it works again. */
export const accountExpired = defineNotification({
    name: "accountExpired",
    title: t.context("title")`Accounts`,
    description: t`An account you connected needs a new sign-in.`,
    icon: "log-in",
    interruption: "active",
    content: { title: t.context("title")`Sign in again` },
    summary: t`${plural(argument("count"), { one: "# account", other: "# accounts" })}`,
    while: {
        object: connection,
        where: { expiredAt: { isNotNull: true }, storedAt: { isNotNull: true } },
        audience: { kind: "field", field: "createdBy", reason: "requested" },
    },
});
