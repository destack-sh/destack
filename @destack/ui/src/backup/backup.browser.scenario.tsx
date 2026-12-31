import { principal, through } from "@destack/access";
import { user } from "@destack/account/object";
import {
    backup,
    type BackupComparison,
    installation,
    installationRevision,
    PLANNED_CONDITION,
    READY_CONDITION,
} from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import { type JsonObject, present } from "@destack/schema";
import {
    defineObject,
    field,
    presentable,
    revision,
    SYNCED,
    tracked,
    trashable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { type JSX, Outlet, Show, useLink } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionButton, ActionDialog } from "../action/index.ts";
import { Page, PageMain } from "../page/index.ts";
import {
    ObjectFilterAdd,
    ObjectFilterBar,
    ObjectFilterClear,
    ObjectFilterList,
} from "../object-filter/index.ts";
import { Toaster } from "../toast/index.ts";
import {
    BackupCards,
    BackupHistory,
    BackupHistoryDays,
    BackupHistoryList,
    BackupImport,
    BackupList,
    BackupProperties,
    BackupStatus,
    useImport,
} from "./index.ts";
import { BackupPreview } from "./restore.tsx";

/** A note in the history beside the backups. */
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
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** A drawing beside the notes. */
const drawing = defineObject(
    {
        name: "drawing",
        plural: "drawings",
        title: t`${plural(argument("count"), { one: "drawing", other: "drawings" })}`,
        icon: "image",
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({ title: "title" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** The backups, whose copies before a restore record it in the history as a machine does. */
const restorable = backup.implement({
    methods: {
        compare: async () => await Promise.resolve(IMPORT),
        isNew: async () => await Promise.resolve(true),
        observe: {
            handle: async (call, next) => {
                // observe a backup that no restore made, and the copy of an undo
                const answer = await next(call);
                const { id } = call.target;
                const copy = await call.read(backup).findFirst({ where: { id } });
                const undone = copy?.undoes?.id;
                const undo =
                    undone === undefined
                        ? undefined
                        : await call.read(backup).findFirst({
                              where: { id: backup.identifier(undone), reason: "restore" },
                          });
                if (copy?.reason !== "restore" || undo !== undefined) {
                    return answer;
                }

                // record the restore in the revision of its copy
                const found = await call.read(revision).findFirst({ where: { parent: { id } } });
                const before = present(found, "the revision of the copy");
                const after = { ...before, kind: "revert" as const, revision: before.revision + 1 };
                await call.write({ table: revision.table, before, after });

                return answer;
            },
        },
    },
});

/** The person of the page. */
const PERSON = user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-00000000e004");

/** The last change of the objects in the scenarios. */
const CHANGED = {
    description: null,
    author: PERSON,
    updatedAt: 1_798_592_400_000,
};

/** What a restore changes in the scenarios. */
const COMPARISON: BackupComparison = {
    changes: [
        {
            ...note.typeReference,
            added: 1,
            changed: 2,
            trashed: 0,
            deleted: 0,
            objects: [
                {
                    ...CHANGED,
                    id: "note-01996ab0-0000-7000-8000-000000000001",
                    title: "Launch plan for June",
                    kind: "changed",
                    edit: {
                        edition: note.edition,
                        fields: {
                            title: {
                                before: "Launch plan for June",
                                after: "Launch plan for May",
                            },
                        },
                        texts: [],
                        others: 0,
                    },
                },
                {
                    ...CHANGED,
                    id: "note-01996ab0-0000-7000-8000-000000000002",
                    title: "Groceries",
                    kind: "changed",
                    edit: null,
                },
                {
                    ...CHANGED,
                    id: "note-01996ab0-0000-7000-8000-000000000003",
                    title: "Offsite",
                    kind: "added",
                    edit: null,
                },
            ],
        },
    ],
    other: { added: 0, changed: 2, deleted: 0 },
    people: [
        { id: PERSON.id, type: PERSON.type, count: 2 },
        { id: "group-01996ab0-0000-7000-8000-000000000001", type: "group", count: 1 },
        { id: "email:grace@example.org", type: "contact", count: 1 },
    ],
    resources: [{ type: "bucket", id: "bucket", name: "Photos", added: 4, changed: 0, deleted: 1 }],
    file: null,
};

/** What an import changes in the scenarios. */
const IMPORT: BackupComparison = {
    ...COMPARISON,
    file: {
        installations: [
            {
                id: "installation-notes",
                name: "calendar",
                title: t.context("title")`Calendar`,
                icon: "calendar",
                color: "red",
                publisher: null,
                types: [{ ...note.typeReference, title: note.title }],
                code: "release",
                trust: "untrusted",
                access: [
                    {
                        title: t.context("title")`Events`,
                        icon: "calendar",
                        actions: ["read", "write"],
                        asks: [],
                        limits: [],
                    },
                ],
            },
        ],
        omitted: [
            { kind: "secret", id: "secret", title: "Weather key", count: 1 },
            { kind: "installation", id: "package", title: "Budget", count: 42 },
        ],
    },
};

/** The page of what a restore changes. */
const previewRoute = defineRoute("/backup", {
    title: t.context("title")`Backup`,
    component: async () => ({ default: Preview }),
});

/** A diary showing its history with its backups. */
const diary = defineView({
    name: "diary",
    title: t.context("title")`Notes`,
    objects: [note, drawing, revision, restorable, installation],
    routes: [
        defineRoute("/history", {
            title: t.context("title")`History`,
            component: async () => ({ default: Changes }),
        }),
        defineRoute("/backups", {
            title: t.context("title")`Backups`,
            component: async () => ({ default: BackupList }),
        }),
        previewRoute,
        defineRoute("/cards", {
            title: t.context("title")`Backups`,
            component: async () => ({ default: Cards }),
        }),
        defineRoute("/import", {
            title: t.context("title")`Import`,
            component: async () => ({ default: () => <Import /> }),
        }),
    ],
    component: async () => ({
        default: () => (
            <Toaster>
                <Outlet view={diary} />
                <ActionDialog />
            </Toaster>
        ),
    }),
});

/** The time between two entries of the history, in milliseconds. */
const MINUTE = 60_000;

/** The time after which a change is a row of its own, in milliseconds. */
const HOUR = 60 * MINUTE;

/** The version the installation follows next. */
const DESIRED = installationRevision.reference(
    "space-01a2a3e4-0000-7000-8000-000000000001",
    installationRevision.identifier("installation-revision-01a2a3e4-0000-8000-8000-000000000001"),
);

/** The titles of the rows. */
const TITLES = { css: "[data-slot=object-list-item-title]" } as const;

/** The words for what the changes did. */
const WORDS = { css: "[data-slot=revision-word]" } as const;

/** The buttons of the rows. */
const ACTIONS = "[data-slot=revision-undo] button";

/** The request of a restore. */
const REQUEST = {
    requestId: "01996ab0-0000-7000-8000-000000000001",
    requestedAt: 1_798_592_400_000,
    caller: PERSON,
    failedAt: null,
    pending: [],
    selection: null,
};

/** The report that a backup is copied. */
const COPIED = { status: "true", reason: "copied", message: "" } as const;

/** Report that a backup is copied, or that its restore moved. */
function observe(name: string, fields: JsonObject = { copiedAt: 1_798_592_400_000 }) {
    return {
        call: "backup.observe",
        input: {
            id: `$${name}`,
            observedGeneration: `$${name}.generation`,
            condition: READY_CONDITION,
            fields,
            decision: COPIED,
        },
    };
}

/** Back up by the schedule. */
function schedule(name: string) {
    return { call: "backup.record", input: { reason: "schedule" }, bind: name };
}

/** Show a history without changes. */
export const backupEmpty = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "empty",
    parameters: {},
    when: [{ set: { path: "/history" } }],
});

/** List the changes, with each backup at its time. */
export const backupHistory = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "history",
    from: backupEmpty,
    parameters: {},
    when: [
        { call: "note.create", as: "owner", input: { title: "Offsite" } },
        { wait: MINUTE },

        // back up by the schedule
        schedule("automatic"),
        observe("automatic"),
        { wait: MINUTE },

        // back up as a person
        {
            call: "backup.create",
            as: "owner",
            input: { title: "Before the move" },
            bind: "own",
        },
        observe("own"),
    ],
    then: [{ texts: TITLES, is: ["Backup, 02:03", "Backup, 02:02", "Offsite"] }],
});

/** Filter the changes by a pressed day, then read what they did to an installation. */
export const backupDay = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "day",
    from: backupHistory,
    parameters: {},
    when: [
        // delete a note
        { call: "note.create", as: "owner", input: { title: "Draft" }, bind: "draft" },
        { wait: MINUTE },
        { call: "note.delete", as: "owner", input: { id: "$draft" } },
        {
            click: { css: "[data-slot=object-filter-days] button:last-child" },
            then: [
                {
                    texts: { css: "[data-slot=object-filter-days] [aria-live]" },
                    is: ["3 changes1 deleted"],
                },
                {
                    texts: TITLES,
                    is: ["Draft", "Draft", "Backup, 02:03", "Backup, 02:02", "Offsite"],
                },
                { texts: { css: "[data-slot=filter-item]" }, is: ["Timeis1 Oct 2026"] },
            ],
        },
        {
            click: { role: "button", name: "Yesterday" },
            then: [{ texts: TITLES, is: [] }],
        },
        { press: "Escape" },

        // add an installation
        {
            call: "installation.create",
            as: "owner",
            input: {
                packageId: "package-01a20874-9902-72d2-82c8-45c26af8a821",
                name: "tasks",
                source: { kind: "channel", channel: "latest" },
                trust: "untrusted",
            },
            bind: "tasks",
        },
        { wait: HOUR },

        // follow another version
        {
            call: "installation.observe",
            input: {
                id: "$tasks",
                observedGeneration: "$tasks.generation",
                condition: PLANNED_CONDITION,
                fields: { desired: DESIRED },
                decision: { status: "true", reason: SYNCED, message: "" },
            },
        },
        { wait: HOUR },

        // remove it
        { call: "installation.delete", as: "owner", input: { id: "$tasks" } },
    ],
    then: [{ texts: WORDS, is: ["Removed", "Updated", "Added", "Deleted", "Created", "Created"] }],
});

/** List the backups, the latest first. */
export const backupList = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "list",
    from: backupHistory,
    parameters: {},
    when: [{ set: { path: "/backups" } }],
    then: [{ texts: TITLES, is: ["Before the move", "Automatic backup"] }],
});

/** Show no cards without a backup. */
export const backupCards = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "cards",
    parameters: {},
    when: [{ set: { path: "/cards" } }],
    then: [{ count: { css: "[data-slot=backup-cards]" }, is: 0 }],
});

/** Select a backup by its card. */
export const backupCard = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "card",
    from: backupCards,
    parameters: {},
    when: [
        // add the app of the objects
        {
            call: "installation.create",
            as: "owner",
            input: {
                packageId: note.typeReference.packageId,
                name: "notes",
                source: { kind: "channel", channel: "latest" },
                trust: "untrusted",
            },
        },

        // back up one type by the schedule, then several as a person
        schedule("automatic"),
        observe("automatic", {
            copiedAt: 1_798_592_400_000,
            contents: [{ ...note.typeReference, count: 124 }],
            size: 48_200_000,
        }),
        { wait: MINUTE },
        {
            call: "backup.create",
            as: "owner",
            input: { title: "Before the move" },
            bind: "own",
        },
        observe("own", {
            copiedAt: 1_798_592_400_000,
            contents: [
                { ...note.typeReference, count: 12_400 },
                { ...drawing.typeReference, count: 312 },
            ],
            size: 1_490_000_000,
        }),
        { click: { role: "button", name: "Before the move" } },
    ],
    then: [
        {
            texts: { css: "[data-slot=backup-cards] [aria-pressed=true]" },
            is: ["Before the move"],
        },
        {
            texts: { css: "[data-slot=backup-cards] [aria-pressed=false]" },
            is: ["Today"],
        },
        { count: { text: "124 objects" }, is: 1 },
        { count: { text: "12.7K objects" }, is: 1 },
        { count: { role: "link", name: "Restore" }, is: 2 },
    ],
});

/** Show a failed backup before the complete ones, without a restore. */
export const backupFailed = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "failed",
    from: backupCard,
    parameters: {},
    when: [
        { wait: MINUTE },
        schedule("full"),
        {
            call: "backup.observe",
            input: {
                id: "$full",
                observedGeneration: "$full.generation",
                condition: READY_CONDITION,
                decision: { status: "false", reason: "DISK_EXHAUSTED", message: "" },
            },
        },
    ],
    then: [
        {
            texts: { css: "[data-slot=backup-cards] [aria-pressed]" },
            is: ["Today", "Before the move", "Today"],
        },
        { count: { text: "The disk is full" }, is: 1 },
        { count: { role: "link", name: "Restore" }, is: 2 },
    ],
});

/** Show a backup under way before the complete ones, in place of the failed one. */
export const backupRunning = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "running",
    from: backupFailed,
    parameters: {},
    when: [{ wait: MINUTE }, schedule("next")],
    then: [
        {
            texts: { css: "[data-slot=backup-cards] [aria-pressed]" },
            is: ["Today", "Before the move", "Today"],
        },
        { count: { text: "Backing up" }, is: 1 },
        { count: { text: "The disk is full" }, is: 0 },
    ],
});

/** Select a backup by its line in the list. */
export const backupLine = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "line",
    from: backupHistory,
    parameters: {},
    when: [{ click: { role: "button", name: "Backup, 02:02" } }],
    then: [
        { texts: { css: "[aria-pressed=true]" }, is: ["Today", "Backup, 02:02"] },
        {
            texts: { css: "[data-slot=backup-cards] [aria-pressed=false]" },
            is: ["Before the move"],
        },
    ],
});

/** Clear the selection by a second press of the backup's card. */
export const backupCleared = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "cleared",
    from: backupLine,
    parameters: {},
    when: [{ click: { css: "[data-slot=backup-cards] [aria-pressed=true]" } }],
    then: [{ count: { css: "[aria-pressed=true]" }, is: 0 }],
});

/** Disable every restore and undo while a restore runs. */
export const backupRestoring = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "restoring",
    from: backupHistory,
    parameters: {},
    when: [
        { wait: MINUTE },
        { call: "backup.create", as: "owner", input: { reason: "restore" }, bind: "copy" },
        observe("copy", {
            copiedAt: 1_798_592_400_000,
            requestId: REQUEST.requestId,
            undoes: { id: "$own" },
        }),
        observe("own", { restore: { ...REQUEST, step: "write" } }),
    ],
    then: [
        {
            texts: TITLES,
            is: ["Before the move", "Backup, 02:03", "Backup, 02:02", "Offsite"],
        },
        { texts: WORDS, is: ["Restoring", "Created"] },
        { count: { text: "Restoring, 2 of 3" }, is: 1 },
        { count: { css: `${ACTIONS}:not(:disabled):not([aria-disabled=true])` }, is: 0 },
    ],
});

/** Undo a finished restore from its row. */
export const backupRestored = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "restored",
    from: backupRestoring,
    parameters: {},
    when: [observe("own", { restore: null })],
    then: [
        {
            texts: TITLES,
            is: ["Before the move", "Backup, 02:03", "Backup, 02:02", "Offsite"],
        },
        {
            texts: { css: "[data-slot=object-property]" },
            is: ["NextAfter a change, from 03:02"],
        },
        { count: { css: "[data-slot=banner]" }, is: 0 },
        { count: { role: "button", name: "Undo" }, is: 2 },
    ],
});

/** Undo a restore, whose undo alone can be undone. */
export const backupUndone = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "undone",
    from: backupRestored,
    parameters: {},
    when: [
        { wait: MINUTE },
        { call: "backup.create", as: "owner", input: { reason: "restore" }, bind: "undo" },
        observe("undo", { copiedAt: 1_798_592_400_000, undoes: { id: "$copy" } }),
    ],
    then: [
        {
            texts: TITLES,
            is: ["Before the move", "Backup, 02:03", "Backup, 02:02", "Offsite"],
        },
        { texts: WORDS, is: ["Undone", "Created"] },
        { count: { role: "button", name: "Undo" }, is: 1 },
        { count: { role: "button", name: "Redo" }, is: 1 },
    ],
});

/** List the apps of a file, with what an unverified one may do. */
export const backupImport = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "import",
    parameters: {},
    when: [
        { call: "backup.record", input: { reason: "import" }, bind: "file" },
        observe("file", {
            copiedAt: 1_798_592_400_000,
            omitted: [
                { kind: "secret", id: "secret", title: "Weather key", count: 1 },
                { kind: "file", id: "note", title: "Notes", count: 2 },
                { kind: "file", id: "comment", title: "Comments", count: 1 },
            ],
        }),
        { set: { path: "/import" } },
    ],
    then: [
        {
            texts: { css: "[data-slot=item], [data-slot^=backup-o]" },
            is: [
                "CalendarNot verifiedAccess1 note",
                "Launch plan for June → Launch plan for May30 Dec 2026",
                "GroceriesEdited30 Dec 2026",
                "Offsite30 Dec 2026",
                "BudgetCannot run here · 42 not imported",
                "3 missing filesCannot be restored",
            ],
        },
    ],
});

/** List what a restore changes, with who gets access again. */
export const backupPreview = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "preview",
    parameters: {},
    when: [{ set: { path: "/backup" } }],
    then: [
        {
            texts: { css: "[data-slot=backup-people] [data-slot=item]" },
            is: ["Example", "Group", "Contact"],
        },
    ],
});

/** Render what a restore changes. */
function Preview(): JSX.Element {
    return (
        <Page>
            <PageMain>
                <BackupPreview row={{ contents: [] }} comparison={COMPARISON} />
            </PageMain>
        </Page>
    );
}

/** Render the import into a new space. */
function Import(): JSX.Element {
    const row = useImport();

    return <Show when={row()}>{(each) => <BackupImport row={each()} />}</Show>;
}

/** Render the changes, and when the space is backed up. */
function Changes(): JSX.Element {
    const link = useLink(diary);

    return (
        <BackupHistory>
            <ActionButton action={backup.action("create")} />
            <BackupStatus />
            <BackupProperties />
            <BackupHistoryDays />
            <BackupCards link={() => link({ route: previewRoute, parameters: {} })} />
            <ObjectFilterBar>
                <ObjectFilterAdd />
                <ObjectFilterList />
                <ObjectFilterClear />
            </ObjectFilterBar>
            <BackupHistoryList />
        </BackupHistory>
    );
}

/** Render the backups as cards, the pressed one selected. */
function Cards(): JSX.Element {
    const link = useLink(diary);

    return (
        <BackupHistory>
            <BackupCards link={() => link({ route: previewRoute, parameters: {} })} />
        </BackupHistory>
    );
}
