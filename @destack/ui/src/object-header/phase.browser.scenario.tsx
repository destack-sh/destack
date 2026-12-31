import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    archivable,
    customizable,
    defineObject,
    field,
    presentable,
    property,
    trashable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import type { ObjectReference } from "@destack/sync";
import { For, type JSX, Show, useClient, useLink, useQuery, ViewContent } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionButton } from "../action/index.ts";
import { FrameHeader, FrameRoot } from "../frame/index.ts";
import { InspectorPanel } from "../inspector/index.ts";
import { ObjectPhaseBanner } from "./index.ts";

/** A notebook of notes. */
const notebook = defineObject(
    {
        name: "notebook",
        plural: "notebooks",
        icon: "book",
        title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
        scope: [principal.space],
        fields: {
            /** What it is about. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({ title: "title" }),
            customizable(),
            trashable({ within: { days: 30 }, by: "write" }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** A note, in a notebook or alone. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        icon: "file-text",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** What it is about. */
            title: field.string().labeled(t.context("label")`title`),
            /** The notebook it is in. */
            notebook: field
                .reference(notebook, { delete: "keep" })
                .optional()
                .labeled(t.context("label")`notebook`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New note`, permission: "write" }),
    }),
);

/** The action creating a note. */
const createNote = note.action("create");

/** Render the notebooks, each linking its page. */
function Notebooks(): JSX.Element {
    // read the notebooks
    const client = useClient({ notebook });
    const link = useLink(notes);
    const rows = useQuery(() => client.notebook.findMany());

    return (
        <For each={rows()} keyed={(row) => row.id}>
            {(row) => (
                <a
                    {...link({
                        route: notebookRoute,
                        parameters: { notebook: notebook.reference(row().scope, row().id) },
                    })}
                >
                    {row().title}
                </a>
            )}
        </For>
    );
}

/** Render the page of a notebook, with a button for a note in it. */
function Notebook(properties: {
    readonly parameters: { readonly notebook: ObjectReference };
}): JSX.Element {
    // follow the notebook in every phase
    const client = useClient({ notebook });
    const shown = useQuery(() =>
        client.notebook.get({
            scope: properties.parameters.notebook.scope,
            id: notebook.identifier(properties.parameters.notebook.id),
        }),
    );

    return (
        <Show when={shown()}>
            {(row) => (
                <>
                    <FrameHeader>{row().title}</FrameHeader>
                    <ObjectPhaseBanner object={notebook} row={row()} />
                    <ActionButton action={createNote} />
                    <ActionButton action={notebook.action("delete")} />
                    <ActionButton action={notebook.action("archive")} />
                </>
            )}
        </Show>
    );
}

/** Render the sidebar: a button for a note anywhere, and whether each note is in a notebook. */
function Notes(): JSX.Element {
    // read the notes
    const client = useClient({ note });
    const rows = useQuery(() => client.note.findMany());

    return (
        <>
            <ActionButton action={createNote} />
            <For each={rows()} keyed={(row) => row.id}>
                {(row) => <p>{`${row().title} ${row().notebook === null ? "alone" : "inside"}`}</p>}
            </For>
        </>
    );
}

/** The route of a notebook. */
const notebookRoute = defineRoute("/notebooks/:notebook", {
    parameters: { notebook },
    component: async () => ({ default: Notebook }),
});

/** The notes' view, with a sidebar and an inspector. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    objects: [notebook, note, property],
    actions: [createNote],
    routes: [
        defineRoute("/", { collection: notebook, component: async () => ({ default: Notebooks }) }),
        notebookRoute,
    ],
    panels: [
        {
            name: "notes",
            title: t.context("title")`Navigation`,
            region: "start",
            component: async () => ({ default: Notes }),
        },
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: InspectorPanel }),
        },
    ],
    component: async () => ({ default: () => <FrameRoot view={notes} /> }),
});

/** The notes' root, its routes and panels loaded. */
await notes.preload();

/** The button for a note in the notebook. */
const INSIDE = { role: "button", name: "New note", within: { role: "main" } } as const;

/** The button for a note anywhere. */
const ANYWHERE = {
    role: "button",
    name: "New note",
    within: { frame: "Navigation" },
} as const;

/** The button for a property of the notebook. */
const ADD = { role: "button", name: "Add", within: { frame: "Inspector" } } as const;

/** The buttons of a notebook that allows notes, and of one in the trash or archive. */
const BUTTONS = {
    live: [
        { count: INSIDE, is: 1 },
        { count: ANYWHERE, is: 1 },
        { count: ADD, is: 1 },
    ],
    locked: [
        { count: INSIDE, is: 0 },
        { count: ANYWHERE, is: 1 },
        { count: ADD, is: 0 },
    ],
} as const;

/** Offer nothing in a notebook in the trash or archived, and notes outside it. */
export const objectPhaseBannerOffer = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "offer",
    layout: "fullscreen",
    render: () => <ViewContent view={notes} />,
    when: [
        { call: "notebook.create", as: "owner", input: { title: "Trip" } },
        { click: { role: "link", name: "Trip" }, then: BUTTONS.live },
        { click: { role: "button", name: "Archive" }, then: BUTTONS.locked },
        { click: { role: "button", name: "Unarchive" }, then: BUTTONS.live },
        {
            click: { role: "button", name: "Delete", within: { role: "main" } },
            then: BUTTONS.locked,
        },
        { click: ANYWHERE },
        { fill: { role: "textbox", name: "Title", within: { role: "dialog" } }, value: "List" },
        {
            press: "Enter",
            then: [{ count: { text: "List alone", within: { frame: "Navigation" } }, is: 1 }],
        },
        { click: { role: "button", name: "Restore" }, then: BUTTONS.live },
    ],
});
