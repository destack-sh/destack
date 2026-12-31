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

/** A folder of papers. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        icon: "folder",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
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

/** A paper, in a folder or alone. */
const paper = defineObject(
    {
        name: "paper",
        plural: "papers",
        icon: "file-text",
        title: t`${plural(argument("count"), { one: "paper", other: "papers" })}`,
        scope: [principal.space],
        fields: {
            /** What it is about. */
            title: field.string().labeled(t.context("label")`title`),
            /** The folder it is in. */
            folder: field
                .reference(folder, { delete: "keep" })
                .optional()
                .labeled(t.context("label")`folder`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New paper`, permission: "write" }),
    }),
);

/** Create a paper. */
const createPaper = paper.action("create");

/** Render the folders, each linking its page. */
function Folders(): JSX.Element {
    // read the folders
    const client = useClient({ folder });
    const link = useLink(files);
    const rows = useQuery(() => client.folder.findMany());

    return (
        <For each={rows()} keyed={(row) => row.id}>
            {(row) => (
                <a
                    {...link({
                        route: opened,
                        parameters: { folder: folder.reference(row().scope, row().id) },
                    })}
                >
                    {row().title}
                </a>
            )}
        </For>
    );
}

/** Render the page of a folder, with a button for a paper in it. */
function Folder(properties: {
    readonly parameters: { readonly folder: ObjectReference };
}): JSX.Element {
    // follow the folder in every phase
    const client = useClient({ folder });
    const shown = useQuery(() =>
        client.folder.get({
            scope: properties.parameters.folder.scope,
            id: folder.identifier(properties.parameters.folder.id),
        }),
    );

    return (
        <Show when={shown()}>
            {(row) => (
                <>
                    <FrameHeader>{row().title}</FrameHeader>
                    <ObjectPhaseBanner object={folder} row={row()} />
                    <ActionButton action={createPaper} />
                    <button type="button">Details</button>
                    <ActionButton action={folder.action("delete")} />
                    <ActionButton action={folder.action("archive")} />
                </>
            )}
        </Show>
    );
}

/** Render the sidebar: a button for a paper anywhere, and whether each paper is in a folder. */
function Papers(): JSX.Element {
    // read the papers
    const client = useClient({ paper });
    const rows = useQuery(() => client.paper.findMany());

    return (
        <>
            <ActionButton action={createPaper} />
            <For each={rows()} keyed={(row) => row.id}>
                {(row) => <p>{`${row().title} ${row().folder === null ? "alone" : "inside"}`}</p>}
            </For>
        </>
    );
}

/** The route of a folder. */
const opened = defineRoute("/folders/:folder", {
    parameters: { folder },
    component: async () => ({ default: Folder }),
});

/** The files' view, with a sidebar and an inspector. */
const files = defineView({
    name: "files",
    title: t.context("title")`Files`,
    objects: [folder, paper, property],
    actions: [createPaper],
    keybindings: [{ action: createPaper, key: "n" }],
    routes: [
        defineRoute("/", { collection: folder, component: async () => ({ default: Folders }) }),
        opened,
    ],
    panels: [
        {
            name: "papers",
            title: t.context("title")`Navigation`,
            region: "start",
            component: async () => ({ default: Papers }),
        },
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: InspectorPanel }),
        },
    ],
    component: async () => ({ default: () => <FrameRoot view={files} /> }),
});

/** The files' root, its routes and panels loaded. */
await files.preload();

/** The button for a paper in the folder. */
const INSIDE = { role: "button", name: "New paper", within: { role: "main" } } as const;

/** The button for a paper anywhere. */
const ANYWHERE = {
    role: "button",
    name: "New paper",
    within: { frame: "Navigation" },
} as const;

/** The button for what the folder can still take. */
const ADD = { role: "button", name: "Add", within: { frame: "Inspector" } } as const;

/** What a page offers whose folder takes papers, and one whose folder is put away. */
const OFFERED = {
    live: [
        { count: INSIDE, is: 1 },
        { count: ANYWHERE, is: 1 },
        { count: ADD, is: 1 },
    ],
    away: [
        { count: INSIDE, is: 0 },
        { count: ANYWHERE, is: 1 },
        { count: ADD, is: 0 },
    ],
} as const;

/** Offer nothing in a folder in the trash or archived, and papers outside it. */
export const objectPhaseBannerOffer = defineScenario({
    of: files,
    interaction: viewInteraction,
    name: "offer",
    layout: "fullscreen",
    render: () => <ViewContent view={files} />,
    when: [
        { call: "folder.create", as: "owner", input: { title: "Trip" } },
        { click: { role: "link", name: "Trip" }, then: OFFERED.live },
        { click: { role: "button", name: "Archive" }, then: OFFERED.away },
        { click: { role: "button", name: "Unarchive" }, then: OFFERED.live },
        {
            click: { role: "button", name: "Delete", within: { role: "main" } },
            then: OFFERED.away,
        },
        { click: ANYWHERE },
        { fill: { role: "textbox", name: "Title", within: { role: "dialog" } }, value: "List" },
        {
            press: "Enter",
            then: [{ count: { text: "List alone", within: { frame: "Navigation" } }, is: 1 }],
        },
        { click: { role: "button", name: "Details" } },
        { press: "n" },
        { fill: { role: "textbox", name: "Title", within: { role: "dialog" } }, value: "Map" },
        {
            press: "Enter",
            then: [{ count: { text: "Map alone", within: { frame: "Navigation" } }, is: 1 }],
        },
        { click: { role: "button", name: "Restore" }, then: OFFERED.live },
    ],
});
