import { DESCRIBE, intersection, principal, through, union } from "@destack/access";
import { argument, type Message, plural, t } from "@destack/locale";
import type { JsonObject } from "@destack/schema";
import { refuseInput } from "../error/error.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { nested, presentable } from "../trait/index.ts";

/** The kinds of link, each titled from the object that links and from the object it links to. */
export const linkKinds = {
    related: { title: t.context("option")`Related to`, inverse: t.context("option")`Related to` },
    mentions: {
        title: t.context("option")`Mentions`,
        inverse: t.context("option")`Mentioned in`,
        isDerived: true,
    },
    embeds: {
        title: t.context("option")`Embeds`,
        inverse: t.context("option")`Embedded in`,
        isDerived: true,
    },
} as const satisfies Record<
    string,
    { readonly title: Message; readonly inverse: Message; readonly isDerived?: boolean }
>;

/** The link kinds derived from text rather than authored directly. */
const DERIVED_KINDS: ReadonlySet<string> = new Set(
    Object.entries(linkKinds).flatMap(([name, kind]) =>
        "isDerived" in kind && kind.isDerived ? [name] : [],
    ),
);

/** Refuse an authored create or unlink call targeting a derived link kind. */
function requireAuthored(input: JsonObject): void {
    const kind = input["kind"];
    if (typeof kind === "string" && DERIVED_KINDS.has(kind)) {
        throw refuseInput(input, [
            { path: ["kind"], message: `an authored link kind, not derived '${kind}'` },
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
            /** How the object relates to the one it links to. */
            kind: field
                .enum({
                    related: { title: linkKinds.related.title },
                    mentions: { title: linkKinds.mentions.title },
                    embeds: { title: linkKinds.embeds.title },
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
                        union(through("target", "read"), through("target", DESCRIBE)),
                    ),
                    intersection(through("parent", DESCRIBE), through("target", "read")),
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
        // link an object to another once, and remove the link by both objects and its kind
        create: method.create({
            onConflict: { key: "once" },
            title: t.context("action")`Link`,
        }),
        unlink: method.delete({
            key: ["parent", "kind", "target"],
            title: t.context("action")`Remove link`,
        }),
    }),
).implement({
    methods: {
        create: {
            handle: (call, next) => {
                requireAuthored(call.input);

                return next(call);
            },
        },
        unlink: {
            handle: (call, next) => {
                requireAuthored({ kind: call.target.kind });

                return next(call);
            },
        },
    },
});
