import { principal, through } from "@destack/access";
import { user } from "@destack/account/object";
import {
    backup,
    type BackupComparison,
    installation,
    READY_CONDITION,
} from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    presentable,
    revision,
    REVISION_TIMELINE,
    tracked,
} from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { type JSX, LayoutCatalog, LayoutQuery, Outlet, useClient } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionButton, ActionDialog } from "../action/index.ts";
import { Toaster } from "../toast/index.ts";
import {
    BackupChanges,
    BackupFilter,
    BackupHistory,
    BackupStatus,
    restoreBackup,
} from "./index.ts";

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
        traits: [tracked({ by: "write" }), presentable({ title: "title" })],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** What a restore changes in the scenarios. */
const COMPARISON: BackupComparison = {
    changes: [{ ...note.typeReference, added: 3, changed: 12, trashed: 1, deleted: 0 }],
    other: { added: 0, changed: 2, deleted: 0 },
    people: [],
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
                name: "Calendar",
                code: "release",
                trust: "untrusted",
                access: [],
            },
        ],
        omitted: [
            { kind: "secret", id: "secret", title: "Weather key", count: 1 },
            { kind: "installation", id: "package", title: "Budget", count: 42 },
        ],
    },
};

/** A diary showing its history with its backups. */
const diary = defineView({
    name: "diary",
    title: t.context("title")`Notes`,
    objects: [note, revision, backup, installation],
    routes: [
        defineRoute("/history", {
            title: t.context("title")`History`,
            component: async () => ({ default: Changes }),
        }),
        defineRoute("/import", {
            title: t.context("title")`Import`,
            component: async () => ({ default: () => <BackupChanges comparison={IMPORT} /> }),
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

/** The titles of the rows. */
const TITLES = { css: "[data-slot=object-list-item-title]" } as const;

/** The buttons of the rows. */
const ACTIONS = "[data-slot=object-list-item-end] button";

/** The request of a restore. */
const REQUEST = {
    requestId: "01996ab0-0000-7000-8000-000000000001",
    requestedAt: 1_798_592_400_000,
    caller: user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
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

/** List a person's backup and an automatic one between the changes. */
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
    then: [{ texts: TITLES, is: ["Before the move", "Backup", "Offsite"] }],
});

/** Filter the history by its backups. */
export const backupFilter = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "filter",
    from: backupHistory,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Backups" },
            then: [{ texts: TITLES, is: ["Before the move", "Backup"] }],
        },
    ],
});

/** Fold the automatic backups of a day into one row, and unfold them. */
export const backupFold = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "fold",
    from: backupHistory,
    parameters: {},
    when: [
        schedule("second"),
        observe("second"),
        schedule("third"),
        observe("third"),
        {
            wait: 0,
            then: [{ texts: TITLES, is: ["2 backups", "Before the move", "Backup", "Offsite"] }],
        },
        {
            click: { css: "[data-slot=object-list-item-fold] button" },
            then: [
                { texts: TITLES, is: ["Backup", "Backup", "Before the move", "Backup", "Offsite"] },
            ],
        },

        // add a backup before the unfolded ones
        schedule("fourth"),
        observe("fourth"),
    ],
    then: [
        {
            texts: TITLES,
            is: ["Backup", "Backup", "Backup", "Before the move", "Backup", "Offsite"],
        },
    ],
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
            is: ["Restoring Before the move", "Before the move", "Backup", "Offsite"],
        },
        { count: { text: "Writing, 2 of 3" }, is: 1 },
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
            is: ["Restored Before the move", "Before the move", "Backup", "Offsite"],
        },
        { count: { role: "button", name: "Undo" }, is: 1 },
    ],
});

/** Undo a restore, which leaves its row without an undo. */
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
            is: [
                "Undid a restore",
                "Restored Before the move",
                "Before the move",
                "Backup",
                "Offsite",
            ],
        },
        { count: { text: "Undone" }, is: 1 },
        { count: { role: "button", name: "Undo" }, is: 1 },
    ],
});

/** Tell what a restore changes before it starts. */
export const backupRestore = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "restore",
    from: backupHistory,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Restore", nth: 0 },
            then: [
                {
                    texts: { css: "[data-slot=backup-changes] [data-slot=data-list-item]" },
                    is: [
                        "Notes3 come back, 12 change, 1 is removed",
                        "Files in Photos4 come back, 1 is removed",
                        "Settings and other data2 change",
                    ],
                },
            ],
        },
    ],
});

/** List what an import adds, and what it leaves out. */
export const backupImport = defineScenario({
    of: diary,
    interaction: viewInteraction,
    name: "import",
    parameters: {},
    when: [{ set: { path: "/import" } }],
    then: [
        {
            texts: { css: "[data-slot=backup-changes] [data-slot=data-list-item]" },
            is: [
                "Notes3 new, 12 changed, 1 removed",
                "Files in Photos4 new, 1 removed",
                "Settings and other data2 changed",
                "CalendarIsolated from other apps, as its publisher is not verified",
                "Weather keyPasswords are not in files. Enter them again.",
                "BudgetThe app cannot run here, so its objects are left out.",
            ],
        },
    ],
});

/** Render the changes and the backups. */
function Changes(): JSX.Element {
    const client = useClient({ revision });
    const query = new LayoutQuery(client.revision, {
        catalog: new LayoutCatalog(revision),
        within: REVISION_TIMELINE,
    });

    return (
        <>
            <BackupFilter query={query} />
            <ActionButton action={backup.action("create")} />
            <BackupStatus />
            <BackupHistory query={query} />
            <ActionDialog questions={restoreBackup} confirm="default">
                {() => <BackupChanges comparison={COMPARISON} />}
            </ActionDialog>
        </>
    );
}
