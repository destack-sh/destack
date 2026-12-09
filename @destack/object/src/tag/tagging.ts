import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";
import { tag } from "./tag.ts";

/** A tag on an object of any type, which people with the object's tag permission put on. */
export const tagging = defineObject(
    {
        name: "tagging",
        plural: "taggings",
        title: t`${plural(argument("count"), { one: "Tagging", other: "Taggings" })}`,
        scope: [principal.space],
        fields: {
            /** The tag. */
            tag: field.reference(tag, { delete: "cascade" }).local(),
        },
        constraints: {
            once: { kind: "unique", on: ["parent", "tag"] },
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "tag") },
        },
        traits: [nested({ in: "any", add: "tag" }), presentable({ title: "tag" })],
    },
    (method) => ({
        // put a tag on an object, once, and take it off again by the object and the tag
        create: method.create("write", {
            onConflict: { key: "once" },
            title: t.context("action")`Add tag`,
        }),
        update: false,
        untag: method.delete("write", {
            key: ["parent", "tag"],
            title: t.context("action")`Remove tag`,
        }),
    }),
);
