import { space } from "@destack/account/object";
import { relation, permission } from "@destack/access";
import { defineObject, field, orderable, presentable, published } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A principal's star on any object, in their own order, published while its object is. */
export const favourite = defineObject(
    {
        name: "favourite",
        plural: "favourites",
        title: t`${plural(argument("count"), { one: "Favourite", other: "Favourites" })}`,
        scope: space,
        fields: {
            /** The principal. */
            owner: field.subject().caller(),
            /** The object starred, of any type and in any space. */
            object: field.reference().inverse("favourites"),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            permissions: { own: relation("owner"), list: permission("own") },
        },
        traits: [
            orderable({ within: "owner", move: "own" }),
            presentable({ title: "object" }),
            published({ to: "universe" }),
        ],
    },
    (method) => ({
        /** Star an object, once per principal. */
        create: method.create("own"),
        list: method.list(),
        delete: method.delete("own"),
    }),
);
