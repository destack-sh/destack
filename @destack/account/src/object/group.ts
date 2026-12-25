import { anyone, permission, principal, relation, through, union } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { approval, defineObject, field } from "@destack/object";
import { account } from "./account.ts";
import { organization } from "./organization.ts";
import { user } from "./user.ts";
import { DisplayName } from "./display-name.ts";
import { nested, presentable, shareable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A set of principals roles bind to at once, nested in a parent group of the same scope. */
export const group = defineObject(
    {
        name: "group",
        plural: "groups",
        title: t`${plural(argument("count"), { one: "group", other: "groups" })}`,
        description: t`Everyone in a group gets the group's roles.`,
        icon: "users",
        scope: [account, organization],
        fields: { name: field.string(DisplayName).labeled(t.context("label")`name`) },
        constraints: {
            scopeName: { kind: "unique", on: ["scope", "name"] },
            scopeId: { kind: "unique", on: ["scope", "id"] },
        },
        access: {
            represents: principal.group,
            contributes: [{ object: () => approval, relation: "approver", members: "member" }],
            relations: {
                member: {
                    subjects: [
                        user,
                        principal.installation,
                        principal.agent,
                        principal.group.members("member"),
                        account.members("member"),
                    ],
                },
                public: { subjects: [anyone.all()] },
            },
            permissions: {
                list: union(permission("read"), relation("public")),
                read: through("organization", "read"),
                write: union(through("organization", "manage"), permission("manage")),
                manage: through("organization", "manage"),
            },
            relationships: { read: "read" },
            reserved: ["write"],
        },
        traits: [
            presentable({ title: "name", icon: true, color: true }),
            nested({
                in: "self",
                optional: true,
                delete: "restrict",
                add: "write",
                move: "write",
            }),
            shareable({ by: "manage" }),
        ],
    },
    (method) => ({
        get: method.get({ permission: "list" }),
        create: method.create({
            title: t.context("action")`New group`,
            fields: ["name", "icon", "color"],
        }),
        update: method.update({ fields: ["name", "icon", "color"] }),
        delete: method.delete(),
    }),
);
/** A group of an account or an organization. */
export type Group = SelectRecord<typeof group.table>;
