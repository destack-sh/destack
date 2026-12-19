import { space } from "@destack/account/object";
import { relation } from "@destack/access";
import { definePackage, defineObject, field, tracked } from "@destack/object";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";

/** A notebook in a space, which its owner writes in, its changes kept as revisions. */
export const notebook = defineObject(
    {
        name: "notebook",
        plural: "notebooks",
        title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
        scope: space,
        fields: {
            /** The principal who created the notebook. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: {
            permissions: { read: relation("owner"), manage: relation("owner") },
            reserved: ["read", "manage"],
        },
        traits: [tracked({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title"] }),
    }),
);

/** The notebooks Example publishes. */
export default definePackage({
    title: t`Notebooks`,
    description: t`Keep notebooks.`,
    icon: "notebook",
    color: "gray",
    objects: [notebook],
});
