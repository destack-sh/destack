import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    checkpoint,
    defineObject,
    field,
    presentable,
    revision,
    tracked,
    trashable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, Outlet, Show, useClient, useQuery } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionDialog } from "../action/index.ts";
import { Toaster } from "../toast/index.ts";
import {
    History,
    HistoryContent,
    HistoryList,
    HistoryPreview,
    HistorySidebar,
    HistoryTitle,
} from "./history.tsx";

/** A note with versions. */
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
            trashable({ by: "write", within: { days: 30 } }),
            presentable({ title: "title" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** A notebook showing its history. */
const notebook = defineView({
    name: "notebook",
    title: t.context("title")`Notes`,
    objects: [note, revision, checkpoint],
    routes: [
        defineRoute("/note", {
            title: t.context("title")`Note`,
            component: async () => ({ default: Note }),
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

/** The note as a version left it. */
const PREVIEW = { css: "[data-slot=history-preview]" };

/** The banner above an old version. */
const BANNER = { css: "dialog [data-slot=banner]" };

/** Open the first note at its current version. */
export const historyVersionPage = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "versionPage",
    parameters: {},
    when: [{ set: { path: "/note?version=current" } }],
});

/** Open a version by its address, then another from the list. */
export const historyVersion = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "version",
    from: historyVersionPage,
    parameters: {},
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            bind: "note",
        },
        { wait: 3_600_000 },
        {
            call: "note.update",
            as: "owner",
            input: { id: "$note", summary: "Three days" },
            then: [
                { count: { role: "option" }, is: 2 },
                { count: BANNER, is: 0 },
            ],
        },
        {
            click: { role: "option", nth: 1 },
            then: [
                { count: { role: "option", selected: true }, is: 1 },
                { count: BANNER, is: 1 },
            ],
        },
    ],
});

/** Go back to the versions on a phone, and open an old one below its banner. */
export const historyVersionPhone = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "versionPhone",
    from: historyVersionPage,
    globals: { device: "phone" },
    parameters: {},
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            bind: "note",
        },
        { wait: 3_600_000 },
        { call: "note.update", as: "owner", input: { id: "$note", summary: "Three days" } },
        {
            click: { role: "button", name: "Back" },
            then: [{ count: { role: "option" }, is: 2 }],
        },
        {
            click: { role: "option", nth: 1 },
            then: [
                { count: BANNER, is: 1 },
                { count: { role: "button", name: "Restore this version" }, is: 1 },
            ],
        },
    ],
});

/** Cover the window with an old version, then return to the dialog's size. */
export const historyFull = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "full",
    from: historyVersion,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Full screen" },
            then: [
                { count: { role: "button", name: "Full screen" }, is: 0 },
                { style: "border-start-start-radius", of: { role: "dialog" }, is: "0px" },
            ],
        },
        {
            click: { role: "button", name: "Exit full screen" },
            then: [{ count: { role: "button", name: "Full screen" }, is: 1 }],
        },
    ],
});

/** Restore an old version from its banner, then open the history at the object as it stands. */
export const historyRestore = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "restore",
    from: historyVersion,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Restore this version" },
            then: [
                { count: { role: "dialog" }, is: 0 },
                { count: BANNER, is: 0 },
            ],
        },
    ],
});

/** Show the title a note in the trash has, then the one it had at an old version. */
export const historyVersionTrashed = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "versionTrashed",
    from: historyVersionPage,
    parameters: {},
    when: [
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            bind: "note",
        },
        { wait: 3_600_000 },
        { call: "note.update", as: "owner", input: { id: "$note", title: "Retreat" } },
        { wait: 3_600_000 },
        {
            call: "note.delete",
            as: "owner",
            input: { id: "$note" },
            then: [{ texts: PREVIEW, is: ["Retreat"] }],
        },
        {
            click: { role: "option", nth: 2 },
            then: [{ texts: PREVIEW, is: ["Offsite"] }],
        },
    ],
});

/** Keep the history closed at an address without a version. */
export const historyClosed = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "closed",
    parameters: {},
    when: [
        { set: { path: "/note" } },
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
});

/** Say that the version of an address is gone. */
export const historyVersionMissing = defineScenario({
    of: notebook,
    interaction: viewInteraction,
    name: "versionMissing",
    parameters: {},
    when: [
        { set: { path: "/note?version=revision-01996ab0-0000-7000-8000-000000000099" } },
        {
            call: "note.create",
            as: "owner",
            input: { title: "Offsite", summary: "Two days" },
            then: [{ count: { text: "This version no longer exists" }, is: 1 }],
        },
    ],
});

/** Render the first note with its history. */
function Note(): JSX.Element {
    const client = useClient({ note });
    const found = useQuery(() => client.note.findFirst({ deleted: "include" }));

    return (
        <Show when={found()}>
            {(row) => (
                <History object={note} reference={note.reference(row().scope, row().id)}>
                    <HistoryContent>
                        <HistoryPreview object={note}>
                            {(version) => <p>{version().title}</p>}
                        </HistoryPreview>
                        <HistorySidebar>
                            <HistoryTitle />
                            <HistoryList />
                        </HistorySidebar>
                    </HistoryContent>
                </History>
            )}
        </Show>
    );
}
