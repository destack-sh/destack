import { anyone, permission, principal, relation, through, union } from "@destack/access";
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
        description: t`Agents act with their own access. Share one to let people use it.`,
        icon: "bot",
        scope: [account, organization],
        fields: { name: field.string(DisplayName).labeled(t.context("label")`name`) },
        container: "scope",
        access: {
            represents: principal.agent,
            relations: { public: { subjects: [anyone.all()] } },
            permissions: {
                list: union(permission("read"), relation("public")),
                create: through("organization", "manage"),
                impersonate: permission("write"),
            },
            reserved: ["impersonate"],
        },
        traits: [
            presentable({
                title: "name",
                icon: { accept: ["image/*"], size: PICTURE_BYTES },
                color: true,
                shape: "bot",
            }),
            shareable({}),
        ],
    },
    (method) => ({
        get: method.get({ permission: "list" }),
        create: method.create({
            title: t.context("action")`New agent`,
            fields: ["name", "icon", "color"],
        }),
        update: method.update({ fields: ["name", "icon", "color"] }),
        delete: method.delete(),
    }),
);
/** An agent of an account or an organization. */
export type Agent = SelectRecord<typeof agent.table>;
