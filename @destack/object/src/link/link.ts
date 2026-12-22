import { PRESENT, intersection, principal, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import type { JsonObject } from "@destack/schema";
import { refuseInput } from "../error/error.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";

/** Refuse an unlink call targeting a mention or embed, which its text owns. */
function requireDirect(input: JsonObject): void {
    const kind = input["kind"];
    if (kind !== "direct") {
        throw refuseInput(input, [
            { path: ["kind"], message: "a direct link, not a mention or embed from text" },
        ]);
    }
}

/** A link from an object of any type to another, authored or derived from text. */
export const link = defineObject(
    {
        name: "link",
        plural: "links",
        title: t`${plural(argument("count"), { one: "link", other: "links" })}`,
        scope: [principal.space],
        fields: {
            /** How the link was made: directly, or by a mention or embed in the object's text. */
            kind: field
                .enum({
                    direct: { title: t.context("option")`Related to` },
                    mention: { title: t.context("option")`Mentions` },
                    embed: { title: t.context("option")`Embeds` },
                })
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
        // link an object to another once directly, and remove the link by both objects and its kind
        create: method.create({
            filled: ["kind"],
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
        // make every link a person adds direct
        create: (call, next) => next(call.with({ input: { ...call.input, kind: "direct" } })),
        unlink: {
            handle: (call, next) => {
                requireDirect({ kind: call.target.kind });

                return next(call);
            },
        },
    },
});
