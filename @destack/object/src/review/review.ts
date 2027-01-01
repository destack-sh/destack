import { principal, relation, through, union } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { published } from "../trait/published.ts";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";

/** The longest review text: a few paragraphs. */
const TEXT_LENGTH = 10_000;

/** A principal's rating of any object, with an optional text, published while its object is. */
export const review = defineObject(
    {
        name: "review",
        plural: "reviews",
        title: t`${plural(argument("count"), { one: "review", other: "reviews" })}`,
        scope: [principal.space],
        fields: {
            /** The principal reviewing. */
            owner: field.subject().caller(),
            /** The object reviewed, of any type and in any space. */
            object: field.reference().inverse("reviews"),
            /** The rating, from one to five stars. */
            rating: field.integer(schema.int().min(1).max(5)).labeled(t.context("label")`rating`),
            /** What the reviewer writes. */
            text: field
                .string(schema.string().max(TEXT_LENGTH))
                .default("")
                .labeled(t.context("label")`text`),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            package: "object-package-id",
            permissions: {
                read: union(relation("owner"), through("object", "read")),
                write: relation("owner"),
            },
            reserved: ["write"],
        },
        traits: [published({ to: "universe" })],
    },
    (method) => ({
        /** Review an object, once per principal. */
        create: method.create(),
        update: method.update({ fields: ["rating", "text"] }),
        list: method.list(),
        delete: method.delete(),
    }),
);
