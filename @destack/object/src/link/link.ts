import { PRESENT, intersection, principal, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { refuseInput } from "../error/error.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";

/** A link from an object of any type to another, authored or derived from text. */
export const link = defineObject(
    {
        name: "link",
        plural: "links",
        title: t`${plural(argument("count"), { one: "link", other: "links" })}`,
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
        },
        constraints: {
            once: {
                kind: "unique",
                on: ["parent", "kind", "target"],
            },
        },
        access: {
            permissions: {
                read: union(
                    intersection(
                        through("parent", "read"),
                        union(through("target", "read"), through("target", PRESENT)),
                    ),
                    intersection(through("parent", PRESENT), through("target", "read")),
                ),
                write: through("parent", "link"),
            },
        },
        traits: [
            nested({ in: "any", add: "link", cascade: ["text"] }),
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
).implement({
    methods: {
        unlink: {
            // keep a mention or an embed, which the object's text owns
            handle: (call, next) => {
                const { kind } = call.target;
                if (kind === "mention" || kind === "embed") {
                    throw refuseInput({ kind }, [
                        { path: ["kind"], message: "a kind people add, not one from text" },
                    ]);
                }

                return next(call);
            },
        },
    },
});
