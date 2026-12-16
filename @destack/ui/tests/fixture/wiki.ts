import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    link,
    objectView,
    presentable,
    property,
    searchable,
    template,
    templated,
    term,
} from "@destack/object";
import { schema } from "@destack/schema";
import { defineView } from "@destack/view/declare";

/** A note of a space, which can be a term of the space's dictionary. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        icon: "sticky-note",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** What the note is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`Title`),
        },
        attachments: [
            term.extend({ by: "write" }),
            link.attach({ by: "write", types: { target: ["self"] } }),
        ],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({ color: true }),
            searchable({ text: ["title"], sort: ["title"] }),
            templated({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New note` }),
        update: method.update(),
        copy: method.copy({ permission: "write" }),
        delete: method.delete(),
    }),
);

/** A wiki of notes and their terms, whose scenarios render one part at a time. */
export const wiki = defineView({
    name: "wiki",
    title: t.context("title")`Wiki`,
    objects: [note, term, template, objectView, property, link],
    component: async () => ({ default: () => null }),
});

/** Write two notes, the first a term with an alias. */
export const WIKI_CALLS = [
    {
        call: "note.create",
        as: "owner",
        input: { title: "Incidents", color: "red" },
        bind: "incidents",
    },
    { call: "note.create", as: "owner", input: { title: "Deploys" }, bind: "deploys" },
    {
        call: "term.define",
        as: "owner",
        input: {
            parent: "$incidents.reference",
            title: "Incident",
            definition: [
                { text: "Anything that breaks the product for people, until it is fixed." },
            ],
            aliases: ["outage"],
        },
        bind: "incident",
    },
    { call: "term.accept", as: "owner", input: { id: "$incident" } },
] as const;

/** Write the two notes, and link Deploys as blocking Incidents. */
export const WIKI_LINK_CALLS = [
    ...WIKI_CALLS,
    {
        call: "link.create",
        as: "owner",
        input: {
            parent: "$deploys.reference",
            kind: "blocks",
            target: "$incidents.reference",
        },
    },
] as const;
