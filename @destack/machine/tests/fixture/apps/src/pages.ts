import { space } from "@destack/account/object";
import { through, relation, principal, union } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { nested, shareable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A workspace of pages, whose members read and edit its pages. */
export const workspace = defineObject(
    {
        name: "workspace",
        plural: "workspaces",
        title: t`${plural(argument("count"), { one: "workspace", other: "workspaces" })}`,
        scope: space,
        fields: {
            /** The principal who created the workspace. */
            owner: field.subject().caller(),
            /** The workspace's name. */
            name: field.string(schema.string().min(1).max(100)),
        },
        access: {
            relations: { member: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("owner"), relation("member")),
                write: union(relation("owner"), relation("member")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({ create: method.create({ permission: "manage", fields: ["name"] }) }),
);

/** A page of a workspace, whose body its members edit live. */
export const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            /** The page's title. */
            title: field.string(schema.string().min(1).max(200)),
            /** The page's body. */
            body: field.text(),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: workspace, delete: "cascade", add: "write" })],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update({ fields: ["title"] }),
    }),
);
