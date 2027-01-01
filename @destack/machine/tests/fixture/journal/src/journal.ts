import { through } from "@destack/access";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import { defineObject, device, field, tracked } from "@destack/object";
import { schema } from "@destack/schema";

/** Journal entries a space's members read and write, their changes kept as revisions. */
export const entry = defineObject({
    name: "entry",
    plural: "entries",
    title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
    scope: space,
    access: {
        permissions: { read: through("scope", "read"), write: through("scope", "write") },
    },
    fields: {
        /** The entry's text. */
        text: field.string(schema.string().min(1)),
    },
    traits: [tracked({ by: "write" })],
});

/** The text of an unfinished entry, which stays on the device. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: device,
        storage: "local",
        access: {
            permissions: { read: through("device", "use"), write: through("device", "use") },
        },
        fields: {
            /** The draft's text. */
            text: field.string(),
        },
    },
    (method) => ({ create: method.create() }),
);
