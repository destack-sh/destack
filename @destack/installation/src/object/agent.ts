import { argument, plural, t } from "@destack/locale";
import { none, principal, relation, self, through, union } from "@destack/access";
import { defineObject, field, presentable } from "@destack/object";
import { installation } from "./installation.ts";

/** A face an installation acts through for its owner: a name, a picture and instructions. */
export const agent = defineObject(
    {
        name: "agent",
        plural: "agents",
        title: t`${plural(argument("count"), { one: "agent", other: "agents" })}`,
        scope: [principal.space],
        fields: {
            /** The name people call the agent by. */
            name: field.string().labeled(t.context("label")`name`),
            /** The installation that runs the agent, which it ends with. */
            installation: field
                .reference(installation, { delete: "cascade" })
                .immutable()
                .labeled(t.context("label")`app`),
            /** The person the agent acts for, its creator, whose access bounds its own. */
            owner: field
                .reference(principal.user, { delete: "cascade" })
                .caller()
                .labeled(t.context("label")`owner`),
            /** What the agent does, which only those who may edit it read. */
            instructions: field
                .text()
                .default([])
                .guard({ read: "write" })
                .labeled(t.context("label")`instructions`),
        },
        access: {
            represents: principal.agent,
            permissions: {
                read: through("scope", "read"),
                list: through("scope", "read"),
                create: union(relation("installation"), through("scope", "manage")),
                write: union(self(), relation("owner"), through("scope", "manage")),
                delete: union(relation("owner"), through("scope", "manage")),
                observe: none(),
            },
            guard: { read: "read", except: ["name", "icon", "installation", "owner"] },
        },
        traits: [presentable({ title: "name", icon: true, card: ["installation", "owner"] })],
    },
    (method) => ({
        create: method.create({ permission: "create", fields: ["name", "installation"] }),
        update: method.update({ fields: ["name"] }),
        delete: method.delete(),
    }),
);
