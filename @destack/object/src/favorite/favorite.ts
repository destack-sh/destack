import { none, permission, principal, relation } from "@destack/access";
import { defineAction } from "../declare/action.ts";
import { currentObject } from "../declare/variable.ts";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { orderable } from "../trait/orderable.ts";
import { presentable } from "../trait/presentable.ts";
import { published } from "../trait/published.ts";
import { argument, plural, t } from "@destack/locale";

/** A principal's star on any object, in their own order, published while its object is. */
export const favorite = defineObject(
    {
        name: "favorite",
        plural: "favorites",
        title: t`${plural(argument("count"), { one: "favorite", other: "favorites" })}`,
        scope: [principal.space],
        fields: {
            /** The principal. */
            owner: field.subject().caller().hidden(),
            /** The object starred, of any type and in any space. */
            object: field.reference().inverse("favorites").hidden(),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            attributes: { "object-package-id": "string" },
            permissions: {
                write: relation("owner"),
                list: permission("write"),
                manage: none(),
            },
            reserved: ["write", "manage"],
        },
        traits: [
            orderable({ within: "owner", move: "write" }),
            presentable({ title: "object" }),
            published({ to: "universe" }),
        ],
    },
    (method) => ({
        /** Star an object, once per principal. */
        create: method.create(),
        list: method.list(),
        delete: method.delete(),
    }),
);

/** Star the object the person sees, or take its star away. */
export const toggleFavorite = defineAction({
    name: "favorite.toggle",
    title: t.context("action")`Favorite`,
    icon: "star",
    category: t.context("title")`Favorites`,
    keybinding: "mod+shift+s",
    focus: "any",
    input: { object: currentObject },
});
