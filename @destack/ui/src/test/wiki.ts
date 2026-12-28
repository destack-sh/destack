import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    accessRequest,
    defineObject,
    field,
    layout,
    link,
    presentable,
    property,
    revision,
    searchable,
    shareable,
    template,
    templated,
} from "@destack/object";
import { connection, integration } from "@destack/connection/object";
import { letter } from "./letter.ts";
import { person } from "./person.ts";
import { session } from "./session.ts";
import { term } from "./term.ts";
import { schema } from "@destack/schema";
import { definePhaseRoute, defineRoute, defineRoutes, defineView } from "@destack/view/declare";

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
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [term.extend({ by: "write" })],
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

/** An article its owner shares by role. */
export const article = defineObject(
    {
        name: "article",
        plural: "articles",
        icon: "file-text",
        title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
        scope: [principal.space],
        fields: {
            /** What the article is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        traits: [presentable({}), shareable({ isPublic: true })],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New article` }),
        update: method.update({ fields: ["title", "access"] }),
    }),
);

/** The route of the sessions. */
export const sessionRoute = defineRoute("/sessions", {
    collection: session,
    component: () => import("./sessions.tsx"),
});

/** The routes of the letters, and of one letter. */
export const letterRoutes = defineRoutes(letter, {
    list: () => import("./letters.tsx"),
    object: () => import("./letter-page.tsx"),
});

/** A wiki of notes and their terms, whose scenarios render one part at a time or its terms. */
export const wiki = defineView({
    name: "wiki",
    title: t.context("title")`Wiki`,
    objects: [
        note,
        article,
        term,
        session,
        person,
        letter,
        link,
        template,
        layout,
        property,
        revision,
        accessRequest,
        connection,
        integration,
    ],
    component: () => import("./root.tsx"),
    keybindings: [
        { key: "u", action: letter.action("read") },
        { key: "u", action: letter.action("unread") },
    ],
    routes: [
        defineRoute("/terms", { collection: term, component: () => import("./terms.tsx") }),
        sessionRoute,
        defineRoute("/waiting", {
            collection: session,
            component: () => import("./waiting.tsx"),
        }),
        defineRoute("/placed", {
            collection: session,
            component: () => import("./placed.tsx"),
        }),
        defineRoute("/people", {
            collection: person,
            component: () => import("./people.tsx"),
        }),
        ...Object.values(letterRoutes),
        definePhaseRoute(() => import("./phases.tsx")),
    ],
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
