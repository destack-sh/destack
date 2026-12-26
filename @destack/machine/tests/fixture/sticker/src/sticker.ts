import { through } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { schema } from "@destack/schema";

/** Stickers on every object that people write. */
export const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
        scope: space,
        fields: {
            /** The sticker's text. */
            text: field.string(schema.string().min(1)).labeled(t.context("label")`text`),
        },
        access: { permissions: { read: through("parent", "read") } },
        traits: [nested({ in: "any", add: "mark" })],
        on: [{ trait: "authored", by: "read" }],
    },
    (method) => ({ create: method.create({ permission: "read" }) }),
);

/** Stamps on the same objects, by a permission that the stickers derive already. */
export const stamp = defineObject(
    {
        name: "stamp",
        plural: "stamps",
        title: t`${plural(argument("count"), { one: "stamp", other: "stamps" })}`,
        scope: space,
        fields: {
            /** The stamp's text. */
            text: field.string(schema.string().min(1)).labeled(t.context("label")`text`),
        },
        access: { permissions: { read: through("parent", "read") } },
        traits: [nested({ in: "any", add: "mark" })],
        on: [{ trait: "authored", by: "read" }],
    },
    (method) => ({ create: method.create({ permission: "read" }) }),
);
