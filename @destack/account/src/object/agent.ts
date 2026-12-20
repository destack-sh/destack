import { permission, principal, through } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { defineObject, field, presentable, shareable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { account } from "./account.ts";
import { DisplayName } from "./display-name.ts";
import { organization } from "./organization.ts";
import { PICTURE_BYTES } from "./user.ts";

/** A service identity of an account or an organization, acting with its own roles. */
export const agent = defineObject(
    {
        name: "agent",
        plural: "agents",
        title: t`${plural(argument("count"), { one: "agent", other: "agents" })}`,
        scope: [account, organization],
        fields: { name: field.string(DisplayName).labeled(t.context("label")`name`) },
        container: "scope",
        access: {
            represents: principal.agent,
            permissions: {
                create: through("organization", "manage"),
                impersonate: permission("write"),
            },
            reserved: ["impersonate"],
        },
        traits: [
            presentable({ title: "name", icon: { accept: ["image/*"], size: PICTURE_BYTES } }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["name"] }),
        update: method.update({ fields: ["name", "icon"] }),
        delete: method.delete(),
    }),
);
/** An agent of an account or an organization. */
export type Agent = SelectRecord<typeof agent.table>;
