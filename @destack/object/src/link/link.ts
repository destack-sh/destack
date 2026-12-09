import { principal, through } from "@destack/access";
import { argument, type Message, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";

/** The kinds of link, each titled from the object that links and from the object it links to. */
export const linkKinds = {
    related: { title: t.context("option")`Related to`, inverse: t.context("option")`Related to` },
    blocks: { title: t.context("option")`Blocks`, inverse: t.context("option")`Blocked by` },
    duplicates: {
        title: t.context("option")`Duplicates`,
        inverse: t.context("option")`Duplicated by`,
    },
    broader: { title: t.context("option")`Part of`, inverse: t.context("option")`Has part` },
    replaces: { title: t.context("option")`Replaces`, inverse: t.context("option")`Replaced by` },
} as const satisfies Record<string, { readonly title: Message; readonly inverse: Message }>;

/** A link from an object of any type to another, such as a task that blocks another task. */
export const link = defineObject(
    {
        name: "link",
        plural: "links",
        title: t`${plural(argument("count"), { one: "Link", other: "Links" })}`,
        scope: [principal.space],
        fields: {
            /** How the object relates to the one it links to. */
            kind: field
                .enum({
                    related: { title: linkKinds.related.title },
                    blocks: { title: linkKinds.blocks.title },
                    duplicates: { title: linkKinds.duplicates.title },
                    broader: { title: linkKinds.broader.title },
                    replaces: { title: linkKinds.replaces.title },
                })
                .labeled(t.context("label")`Kind`),
            /** The object it links to, which reads the links to it as its backlinks. */
            target: field
                .reference()
                .inverse("backlinks")
                .labeled(t.context("label")`Target`),
        },
        constraints: {
            once: {
                kind: "unique",
                on: ["parent", "kind", "target"],
            },
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "link") },
        },
        traits: [nested({ in: "any", add: "link" }), presentable({ title: "target" })],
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
