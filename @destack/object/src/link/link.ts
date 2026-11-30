import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested } from "../trait/index.ts";

/** A link from an object of any type to another, such as a task that blocks another task. */
export const link = defineObject(
    {
        name: "link",
        plural: "links",
        title: t`${plural(argument("count"), { one: "Link", other: "Links" })}`,
        scope: [principal.space],
        fields: {
            /** How the object relates to the one it links to; the inverse reads from the target. */
            kind: field
                .enum({
                    related: { title: t.context("option")`Related to` },
                    blocks: { title: t.context("option")`Blocks` },
                    duplicates: { title: t.context("option")`Duplicates` },
                })
                .labeled(t.context("label")`Kind`),
            /** The object it links to. */
            target: field.object().labeled(t.context("label")`Target`),
        },
        constraints: {
            once: {
                kind: "unique",
                on: [
                    "parentPackageId",
                    "parentType",
                    "parentId",
                    "kind",
                    "targetPackageId",
                    "targetType",
                    "targetScope",
                    "targetId",
                ],
            },
        },
        access: {
            // read a link as its object's readers, and make one as the people who link it
            permissions: { read: through("parent", "read"), write: through("parent", "link") },
        },
        traits: [nested({ in: "any", add: "link" })],
    },
    (method) => ({
        // link an object to another once, and remove the link by both objects and its kind
        create: method.create("write", {
            onConflict: { key: "once" },
            title: t.context("action")`Link`,
        }),
        update: false,
        unlink: method.delete("write", {
            key: ["parent", "kind", "target"],
            title: t.context("action")`Remove link`,
        }),
    }),
);
