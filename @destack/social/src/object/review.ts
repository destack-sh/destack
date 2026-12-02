import { space } from "@destack/account/object";
import { relation, through, union } from "@destack/access";
import { defineObject, field, published } from "@destack/object";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";

/** The longest review text: a few paragraphs. */
const TEXT_LENGTH = 10_000;

/** A principal's rating of any object, with an optional text, published while its object is. */
export const review = defineObject(
    {
        name: "review",
        plural: "reviews",
        title: t`${plural(argument("count"), { one: "Review", other: "Reviews" })}`,
        scope: space,
        fields: {
            /** The principal reviewing. */
            owner: field.subject().caller(),
            /** The object reviewed, of any type and in any space. */
            object: field.object().inverse("reviews"),
            /** The rating, from one to five stars. */
            rating: field.integer(schema.int().min(1).max(5)),
            /** What the reviewer writes. */
            text: field.string(schema.string().max(TEXT_LENGTH)).default(""),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            permissions: {
                read: union(relation("owner"), through("object", "read")),
                own: relation("owner"),
            },
        },
        traits: [published({ to: "universe", fields: ["owner", "object", "rating", "text"] })],
    },
    (method) => ({
        /** Review an object, once per principal. */
        create: method.create("own"),
        update: method.update("own", { fields: ["rating", "text"] }),
        list: method.list("read"),
        delete: method.delete("own"),
    }),
);
