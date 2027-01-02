import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import type { JsonCondition } from "@destack/db";
import {
    defineObject,
    field,
    presentable,
    RelationGraph,
    revision,
    tracked,
    trashable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { ObjectTypeReference } from "@destack/sync";
import {
    createSignal,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    Outlet,
    useClient,
    useQuery,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionDialog } from "../action/index.ts";
import { Facet } from "../facet/index.ts";
import { ObjectFilter, ObjectFilterList } from "../object-filter/index.ts";
import { Toaster } from "../toast/index.ts";
import { RevisionLayout } from "./revision.tsx";

/** A note whose changes can be undone. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        icon: "file-text",
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
            /** What it says, in short. */
            summary: field.string().labeled(t.context("label")`summary`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            tracked({ by: "write" }),
            trashable({ by: "write" }),
            presentable({ title: "title" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** A folder, whose changes stand beside the notes'. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        icon: "folder",
        scope: [principal.space],
        fields: {
            /** The title. */
            label: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write", isPermanent: true }), presentable({ title: "label" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
    }),
);

/** A notebook showing its changes. */
const notebook = defineView({
    name: "notebook",
    title: t.context("title")`Notes`,
    objects: [note, folder, revision],
    routes: [
        defineRoute("/history", {
            title: t.context("title")`History`,
            component: async () => ({ default: Changes }),
        }),
        defineRoute("/types", {
            title: t.context("title")`Types`,
            component: async () => ({ default: Types }),
        }),
    ],
    component: async () => ({
        default: () => (
            <Toaster>
                <Outlet view={notebook} />
                <ActionDialog />
            </Toaster>
        ),
    }),
});

/** The titles of the rows. */
const TITLES = { css: "[data-slot=object-list-item-title]" } as const;

/** List the creation of a note. */
export const revisionCreation = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "creation",
    parameters: {},
    when: [
        { set: { path: "/history" } },
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            bind: "note",
        },
    ],
    then: [{ texts: TITLES, is: ["Offsite"] }],
});

/** List a change by its day, in one word. */
export const revisionLayout = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "changes",
    from: revisionCreation,
    parameters: {},
    when: [
        { wait: 3_600_000 },
        { call: "note.update", as: "owner", input: { id: "$note", summary: "Three days" } },
    ],
    then: [
        { texts: { role: "columnheader" }, is: ["Today"] },
        { texts: TITLES, is: ["Offsite", "Offsite"] },
        { count: { role: "img", name: "Edited" }, is: 1 },
        { count: { role: "img", name: "Created" }, is: 1 },
    ],
});

/** Rename a note, whose changes all have its new title. */
export const revisionRename = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "rename",
    from: revisionCreation,
    globals: { device: "tablet-small" },
    parameters: {},
    when: [
        { wait: 3_600_000 },
        { call: "note.update", as: "owner", input: { id: "$note", title: "Launch plan for May" } },
    ],
    then: [
        {
            texts: TITLES,
            is: ["Launch plan for May", "Launch plan for May"],
        },
    ],
});

/** Undo a change, which adds a change that can be undone. */
export const revisionUndo = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "undoChange",
    from: revisionLayout,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Undo", nth: 0 },
            then: [
                {
                    texts: TITLES,
                    is: ["Offsite", "Offsite"],
                },
            ],
        },
    ],
});

/** Undo a creation, which moves the note to the trash. */
export const revisionUndoCreation = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "undoCreation",
    from: revisionLayout,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Undo", nth: 1 },
            then: [
                {
                    texts: TITLES,
                    is: ["Offsite", "Offsite", "Offsite"],
                },
            ],
        },
    ],
});

/** Delete a folder for good, whose changes have its last title. */
export const revisionRemoved = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "removed",
    from: revisionCreation,
    parameters: {},
    when: [
        { wait: 60_000 },
        { call: "folder.create", as: "owner", input: { label: "Plans" }, bind: "folder" },
        { call: "folder.delete", as: "owner", input: { id: "$folder" } },
    ],
    then: [
        {
            texts: TITLES,
            is: ["Plans", "Plans", "Offsite"],
        },
    ],
});

/** Open the changes by type. */
export const revisionTypesPage = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "typesPage",
    parameters: {},
    when: [{ set: { path: "/types" } }],
});

/** Count the changes by type, and filter them by one. */
export const revisionTypes = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "types",
    from: revisionTypesPage,
    parameters: {},
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite", summary: "Two days" } },
        { call: "note.create", as: "owner", input: { title: "Launch", summary: "In May" } },
        {
            call: "folder.create",
            as: "owner",
            input: { label: "Plans" },
            then: [
                {
                    texts: { css: "[data-slot=facet-item] [data-slot=item]" },
                    is: ["Notes2", "Folders1"],
                },
            ],
        },
        {
            click: { role: "button", name: "Notes 2" },
            then: [
                { texts: { role: "status" }, is: ["note"] },
                { texts: { css: "[data-slot=filter-value]" }, is: ["Notes"] },
            ],
        },
    ],
});

/** Count each change of one type as it follows. */
export const revisionTypeCount = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "typeCount",
    from: revisionTypesPage,
    parameters: {},
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite", summary: "" } },
        { call: "note.create", as: "owner", input: { title: "Launch", summary: "" } },
        { call: "note.create", as: "owner", input: { title: "Budget", summary: "" } },
        { call: "note.create", as: "owner", input: { title: "Hiring", summary: "" } },
        {
            call: "note.create",
            as: "owner",
            input: { title: "Retreat", summary: "" },
            then: [
                {
                    texts: { css: "[data-slot=facet-item] [data-slot=item]" },
                    is: ["Notes5"],
                },
            ],
        },
    ],
});

/** Render the changes counted by type, with the types the filter takes. */
function Types(): JSX.Element {
    // follow the condition the facet writes
    const client = useClient({ revision });
    const catalog = new LayoutCatalog(revision);
    const [where, setWhere] = createSignal<JsonCondition>({}, { ownedWrite: true });
    const facet = useQuery(() =>
        client.revision.facet({ name: "parent", layout: catalog.shown(undefined) }),
    );
    const type = () => ObjectTypeReference.safeParse(where()["parent"]).data?.type;

    return (
        <ObjectFilter
            filters={revision.filters({}, new RelationGraph([revision]))}
            value={where()}
            onValueChange={setWhere}
        >
            <ObjectFilterList />
            <Facet facet={facet()} />
            <output>{type()}</output>
        </ObjectFilter>
    );
}

/** Render the changes. */
function Changes(): JSX.Element {
    const client = useClient({ revision });
    const query = new LayoutQuery(client.revision, {
        catalog: new LayoutCatalog(revision),
        within: {},
    });

    return <RevisionLayout query={query} />;
}
