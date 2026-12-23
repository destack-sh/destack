import { HOME_INSTALLATION, space } from "@destack/account/object";
import { installation } from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import { relationship } from "@destack/object";
import { defineNotification } from "../declare/notification.ts";

/** An object is shared with the recipient. */
export const share = defineNotification({
    name: "share",
    title: t.context("title")`Shared with you`,
    description: t`Someone shares something with you.`,
    icon: "user-plus",
    interruption: "active",
    content: { title: t`${argument("actor")} shared ${argument("title")} with you` },
    summary: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
    on: { object: "any", when: "grant", audience: { kind: "shared" } },
});

/** A space is shared with the recipient, while they have a role on it. */
export const spaceShare = defineNotification({
    name: "spaceShare",
    title: t.context("title")`Spaces shared with you`,
    description: t`Someone shares a space with you.`,
    icon: "user-plus",
    interruption: "active",
    content: { title: t`${argument("actor")} shared ${argument("title")} with you` },
    summary: t`${plural(argument("count"), { one: "# share", other: "# shares" })}`,
    while: {
        object: space,
        parent: { object: installation, where: { name: HOME_INSTALLATION } },
        rows: {
            object: relationship,
            by: "object",
            where: { createdBy: { isNotNull: true }, roleId: { isNotNull: true } },
        },
        audience: { kind: "rowField", field: "subject", reason: "share" },
    },
});
