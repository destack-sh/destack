import { defineObject } from "@destack/object";
import { MailKind } from "@destack/email";
import { space } from "@destack/account/object";
import { provisioned } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A space's mail resource: the sender its installations' email leaves through. */
export const mail = defineObject({
    name: "mail",
    plural: "mails",
    title: t`${plural(argument("count"), { one: "mail service", other: "mail services" })}`,
    restore: "missing",
    scope: space,
    fields: {},
    access: {
        suspended: ["read", "manage"],
    },
    traits: [provisioned({ kind: MailKind })],
});
