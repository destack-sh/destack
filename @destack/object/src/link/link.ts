import {
    PRESENT,
    intersection,
    permission,
    principal,
    resource,
    through,
    union,
} from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { PRESENT_SOURCE, READ_SOURCE } from "../text/policy.ts";
import { nested, presentable } from "../trait/index.ts";

/** A link from an object of any type to another, authored or derived from text. */
export const link = defineObject(
    {
        name: "link",
        plural: "links",
        title: t`${plural(argument("count"), { one: "link", other: "links" })}`,
        snapshot: "none",
        scope: [principal.space],
        fields: {
            /** What the target is to the object: related, in its text, or a kind its type adds. */
            kind: field
                .enum({
                    direct: { title: t.context("option")`Related to` },
                    mention: {
                        title: t.context("option")`Mentions`,
                        inverse: t.context("option")`Mentioned in`,
                    },
                    embed: {
                        title: t.context("option")`Embeds`,
                        inverse: t.context("option")`Embedded in`,
                    },
                })
                .open()
                .default("direct")
                .labeled(t.context("label")`kind`),
            /** The object it links to, which reads the links to it as its backlinks. */
            target: field
                .reference()
                .inverse("backlinks")
                .labeled(t.context("label")`target`),
            /** The text field with the mention or embed, null for a link a person adds. */
            field: field
                .string()
                .optional()
                .readOnly()
                .labeled(t.context("label")`text field`),
        },
        constraints: {
            once: {
                kind: "index",
                on: ["parent", "kind", "target"],
                unique: true,
                where: { field: { isNull: true } },
            },
            text: {
                kind: "index",
                on: ["parent", "field", "kind", "target"],
                unique: true,
                where: { field: { isNotNull: true } },
            },
        },
        access: {
            attributes: { "parent-package-id": "string", "parent-type": "string", field: "string" },
            permissions: {
                // follow the parent for a person's link, its text's readers for one from text
                [READ_SOURCE]: intersection(
                    resource({ field: { isNull: true } }),
                    through("parent", "read"),
                ),
                [PRESENT_SOURCE]: intersection(
                    resource({ field: { isNull: true } }),
                    through("parent", PRESENT),
                ),
                read: union(
                    intersection(
                        permission(READ_SOURCE),
                        union(through("target", "read"), through("target", PRESENT)),
                    ),
                    intersection(permission(PRESENT_SOURCE), through("target", "read")),
                ),
                write: intersection(
                    resource({ field: { isNull: true } }),
                    through("parent", "link"),
                ),
            },
            reserved: ["read", "write", READ_SOURCE, PRESENT_SOURCE],
        },
        traits: [
            nested({ in: "any", add: "link", from: ["text"] }),
            presentable({ title: "target" }),
        ],
    },
    (method) => ({
        // link an object to another once per kind, and remove the link by both objects and its kind
        create: method.create({
            onConflict: { key: "once" },
            title: t.context("action")`Add link`,
            icon: "link",
        }),
        unlink: method.delete({
            key: ["parent", "kind", "target"],
            title: t.context("action")`Remove link`,
            icon: "link-broken",
        }),
    }),
);
