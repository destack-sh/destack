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
        title: t`${plural(argument("count"), { one: "tagging", other: "taggings" })}`,
        scope: [principal.space],
        fields: {
            /** The tag. */
            tag: field
                .reference(tag, { delete: "cascade" })
                .local()
                .labeled(t.context("label")`tag`, "tag"),
        },
        constraints: {
            once: { kind: "unique", on: ["parent", "tag"] },
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "tag") },
        },
        traits: [
            nested({
                in: "any",
                add: "tag",
                capabilities: [
                    {
                        name: "tags",
                        reason: t`Use and add tags in this space`,
                        on: "install",
                        grants: {
                            user: { space: [tag.permission("list"), tag.permission("create")] },
                        },
                    },
                ],
            }),
            presentable({ title: "tag" }),
        ],
    },
    (method) => ({
        // put a tag on an object, once, and take it off again by the object and the tag
        create: method.create({
            onConflict: { key: "once" },
            title: t.context("action")`Add tag`,
            icon: "tag",
        }),
        copy: method.copy(),
        untag: method.delete({
            key: ["parent", "tag"],
            title: t.context("action")`Remove tag`,
            icon: "x",
        }),
    }),
);
