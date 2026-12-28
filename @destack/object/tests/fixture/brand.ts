import { principal, relation, resource, through, union, universe } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, published } from "../../src/index.ts";
import { space } from "../../src/test/space.ts";

/** Brands a space publishes under names of its own across the universe. */
export const brand = defineObject(
    {
        name: "brand",
        plural: "brands",
        title: t`${plural(argument("count"), { one: "brand", other: "brands" })}`,
        scope: space,
        owner: "publisher",
        fields: {
            author: field.reference(principal.user).caller(),
            publisher: field.reference(space).relate("publisher"),
            title: field.string(),
        },
        indexes: {
            title: { on: ["title"], across: () => universe },
            id: { on: ["id"], across: () => universe },
        },
        access: {
            permissions: {
                read: union(resource({}), through("publisher", "read")),
                write: relation("author"),
            },
        },
        traits: [published({ to: "universe" })],
    },
    (method) => ({
        create: method.create({ fields: ["publisher", "title"] }),
        list: method.list(),
    }),
);
