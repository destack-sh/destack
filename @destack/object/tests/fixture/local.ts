import { none, principal, through, permission } from "@destack/access";
import { schema } from "@destack/schema";
import { defineObject, definePackage, device, field } from "../../src/index.ts";
import { testIdentity } from "../../src/test/index.ts";
import { argument, plural, t } from "@destack/locale";

/** People, the user principal local drafts belong to. */
export const user = defineObject({
    name: "user",
    plural: "users",
    title: t`${plural(argument("count"), { one: "User", other: "Users" })}`,
    scope: "universe",
    fields: {},
    access: {
        represents: principal.user,
        permissions: { read: none(), write: none() },
    },
});

/** A draft one device stores only for its signed-in user. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "Draft", other: "Drafts" })}`,
        scope: user,
        storage: "local",
        fields: { text: field.string(schema.string().max(1000)) },
        access: {
            permissions: ["read", "write"],
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** A panel width one device stores for every person using it. */
export const panel = defineObject(
    {
        name: "panel",
        plural: "panels",
        title: t`${plural(argument("count"), { one: "Panel", other: "Panels" })}`,
        scope: device,
        storage: "local",
        fields: { width: field.number() },
        access: {
            permissions: ["read", "write"],
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** A note a device stores for the people signed in on it. */
export const sticky = defineObject(
    {
        name: "sticky",
        plural: "stickies",
        title: t`${plural(argument("count"), { one: "Sticky", other: "Stickies" })}`,
        scope: device,
        storage: "local",
        fields: { text: field.string(schema.string().max(1000)) },
        access: {
            permissions: { write: through("device", "use"), list: permission("write") },
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create(),
    }),
);

/** A memo in its user's scope, replicated from the user's home. */
export const memo = defineObject(
    {
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "Memo", other: "Memos" })}`,
        scope: user,
        fields: { text: field.string(schema.string().max(1000)) },
        access: {
            permissions: ["read", "write"],
        },
    },
    (method) => ({
        create: method.create(),
    }),
);

/** The memos package, served at a user's own scope. */
export const memosPackage = definePackage({
    ...testIdentity,
    objects: [memo],
});
