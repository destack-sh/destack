import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { field } from "../field/field.ts";
import { TextList } from "../field/list.ts";
import { defineObject } from "../object/object.ts";
import { ObjectView } from "../presentation/view.ts";
import type { FindResult } from "../query/item.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { nested, presentable, searchable } from "../trait/index.ts";

/** A defined word of a space, extending the object that explains it. */
export const term = defineObject(
    {
        name: "term",
        plural: "terms",
        title: t`${plural(argument("count"), { one: "Term", other: "Terms" })}`,
        scope: [principal.space],
        fields: {
            /** The word itself, as the dictionary lists it. */
            title: field.string().labeled(t.context("label")`Term`),
            /** What the term means, in a few sentences. */
            definition: field.text(RICH_TEXT).labeled(t.context("label")`Definition`),
            /** Other words for it, such as abbreviations and spellings. */
            aliases: field
                .json(TextList)
                .default([])
                .labeled(t.context("label")`Aliases`, "case-sensitive"),
            /** Whether the space proposes, uses or no longer uses the term. */
            status: field
                .state({
                    initial: "proposed",
                    final: ["deprecated"],
                    states: {
                        proposed: {
                            title: t.context("option")`Proposed`,
                            icon: "circle-dashed",
                        },
                        accepted: {
                            title: t.context("option")`Accepted`,
                            icon: "circle-check",
                            color: "green",
                        },
                        deprecated: {
                            title: t.context("option")`Deprecated`,
                            icon: "ban",
                            color: "gray",
                        },
                    },
                    transitions: {
                        accept: { from: ["proposed"], to: "accepted", permission: "write" },
                        deprecate: {
                            from: ["proposed", "accepted"],
                            to: "deprecated",
                            permission: "write",
                        },
                    },
                })
                .labeled(t.context("label")`Status`),
            /** The same concept in other vocabularies, by their addresses. */
            matches: field
                .json(TextList)
                .default([])
                .labeled(t.context("label")`Matches`, "globe"),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: "any", once: true, add: "write" }),
            presentable({
                subtitle: "definition",
                views: [
                    ObjectView.of({
                        name: "dictionary",
                        title: t.context("title")`Dictionary`,
                        icon: "book-open",
                        orderBy: { title: "asc" },
                        groupBy: ["title"],
                        layout: { kind: "list" },
                        fields: ["definition", "aliases", "status"],
                    }),
                    ObjectView.of({
                        name: "proposed",
                        title: t.context("title")`Proposed`,
                        icon: "circle-dashed",
                        where: { status: { in: ["proposed"] } },
                        orderBy: { title: "asc" },
                        layout: { kind: "list" },
                        fields: ["definition", "aliases"],
                    }),
                ],
            }),
            searchable({ text: ["title", "aliases", "definition"], sort: ["title"] }),
        ],
    },
    (method) => ({
        define: method.create({ title: t.context("action")`Make a term` }),
        update: method.update(),
        remove: method.delete({ title: t.context("action")`Remove term` }),
    }),
);

/** A term as a read gives it. */
export type Term = FindResult<typeof term, typeof term>;
