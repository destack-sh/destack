import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { archivable, nested, presentable, searchable } from "../trait/index.ts";

/** The longest tag name, as long as a short phrase such as Waiting on Ines. */
const NAME_LENGTH = 100;

/** A label people put on objects of any type in a space, such as Q4 launch. */
export const tag = defineObject(
    {
        name: "tag",
        plural: "tags",
        title: t`${plural(argument("count"), { one: "Tag", other: "Tags" })}`,
        scope: [principal.space],
        fields: {
            /** The tag's name. */
            name: field
                .string(schema.string().min(1).max(NAME_LENGTH))
                .labeled(t.context("label")`Name`),
        },
        constraints: {
            once: { kind: "index", on: ["scope", "name"], unique: true },
        },
        access: {
            // let the space's readers read its tags, and its writers make and change them
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({ icon: true, color: true }),
            nested({ in: "self", optional: true, add: "write" }),
            searchable({ text: ["name"], sort: ["name"] }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write"),
        delete: method.delete("write"),
    }),
);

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
            // read a tag on an object as the object's readers, and put one on as its taggers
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
