import { space } from "@destack/account/object";
import { relation, through, union } from "@destack/access";
import { now } from "@destack/db";
import { argument, type Catalog, plural, t } from "@destack/locale";
import {
    approval,
    archivable,
    controlled,
    defineAction,
    defineObject,
    definePackage,
    field,
    nested,
    type ObjectServer,
    RICH_TEXT,
    selected,
    timed,
    tracked,
    trashable,
} from "@destack/object";
import { defineServer } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import type { Crypto } from "@destack/environment";
import { PackageVersion } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { type Identifier, Repeat, schema, TimeZone } from "@destack/schema";
import { Subject } from "@destack/sync";
import { defineNotification } from "../declare/index.ts";
import { reminder } from "../object/reminder.ts";
import notificationPackage from "../package.ts";
import { shareable } from "@destack/object";

/** The documents application, whose changes notify the people sharing its documents. */
export const NOTES = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-000000000002",
    name: "@alice/notes",
    version: "2026.9.0",
});

/** The states of publishing a document. */
const PUBLISHING_STATES = ["publishing", "published", "failed"] as const;

/** Documents their owner shares with editors and viewers, whose changes notify. */
export const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: space,
        fields: {
            /** The principal who created the document. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** The text, with its mentions. */
            body: field.text(RICH_TEXT),
            /** The remarks only its writers read. */
            remarks: field.text(RICH_TEXT).guard({ read: "write" }),
            /** The person asked to approve it, absent until requested. */
            reviewer: field.subject().optional(),
            /** Where publishing it stands, absent before it is published. */
            state: field.enum(PUBLISHING_STATES).optional(),
            /** The principal who approved it, absent until approved. */
            approvedBy: field.subject().optional(),
            /** The latest reply to it, absent before any. */
            reply: field.string().optional(),
        },
        access: { permissions: { create: through("scope", "manage") } },
        traits: [shareable({}), tracked({ by: "read" })],
    },
    (method) => ({
        create: method.create({ fields: ["title", "body"] }),
        update: method.update({
            permission: "write",
            fields: ["title", "reviewer", "state"],
        }),
        approve: method.mutation({ title: t`Approve`, isHidden: true, permission: "write" }),
        answer: method.mutation({
            title: t`Answer`,
            isHidden: true,
            permission: "read",
            input: schema.object({ text: schema.string().min(1) }),
        }),
    }),
    { package: NOTES },
);

/** Journals that record their owner's sessions of changes, without taking change notices. */
export const journal = defineObject(
    {
        name: "journal",
        plural: "journals",
        title: t`${plural(argument("count"), { one: "journal", other: "journals" })}`,
        scope: space,
        fields: {
            /** The principal who created the journal. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: {
            permissions: {
                create: through("scope", "manage"),
                read: relation("owner"),
                manage: union(relation("owner"), through("scope", "manage")),
            },
            reserved: ["read"],
        },
        traits: [tracked({ by: "manage", session: { minutes: 1 } })],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update({ permission: "manage", fields: ["title"] }),
    }),
    { package: NOTES },
);

/** Shelves whose changes and shares notify nobody. */
export const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: {
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: { permissions: { create: through("scope", "manage") } },
        traits: [shareable({}), tracked({ by: "read", isSilent: true })],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update({ permission: "write", fields: ["title"] }),
    }),
    { package: NOTES },
);

/** Folders holding drafts, which people follow to hear of the drafts in them. */
export const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: {
            /** The principal who created the folder. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: { permissions: { create: through("scope", "manage") } },
        traits: [shareable({}), tracked({ by: "read" })],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
    }),
    { package: NOTES },
);

/** Drafts that record their editors' sessions of changes. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: space,
        fields: {
            /** The principal who created the draft. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)).labeled(t`title`),
            /** The person working on the draft, absent while nobody is. */
            assignee: field.subject().optional(),
            /** Whether the draft is open or done. */
            status: field
                .enum(["open", "done"])
                .default("open")
                .labeled(t`status`),
            /** When the draft is due, absent without a deadline. */
            dueAt: field.time().optional(),
            /** Whether the draft waits for someone who may write it. */
            isWaiting: field.boolean().default(false),
            /** The day the draft is to be sent, absent without one. */
            sendOn: field.date().optional(),
            /** The folder holding the draft, absent outside one. */
            folder: field.reference(folder).optional(),
            /** The folder listing the draft, which does not contain it. */
            parent: field.reference(folder).optional(),
        },
        attachments: [approval.attach({ by: "write" })],
        access: {
            permissions: {
                create: through("scope", "manage"),
                read: through("folder", "read"),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [
            shareable({ isPublic: true }),
            tracked({ by: "write", session: { minutes: 1 } }),
            archivable({ by: "write" }),
            trashable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["title", "folder", "parent"] }),
        update: method.update({
            fields: ["title", "assignee", "status", "dueAt", "sendOn", "isWaiting"],
        }),
    }),
    { package: NOTES },
);

/** Jobs, which fail from their check until they end, as their controller alone reports. */
export const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: space,
        fields: {
            /** The principal who created the job. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** When the controller checks the job next, absent once it ended. */
            checkAt: field.time().optional(),
            /** When the job ends. */
            endsAt: field.time(),
            /** Since when the job fails, absent while it does not. */
            failedAt: field.time().optional(),
        },
        access: {
            permissions: { create: through("scope", "manage"), read: relation("owner") },
            reserved: ["read", "list"],
        },
        traits: [
            controlled({
                conditions: {
                    running: {
                        controller: "run",
                        title: t`Running`,
                        reasons: { Failed: t`The job failed.` },
                        times: { Failed: "failedAt" },
                    },
                },
            }),
        ],
    },
    (method) => ({ create: method.create({ fields: ["title", "checkAt", "endsAt"] }) }),
    { package: NOTES },
);

/** Outlines, each a top outline or nested in another, untitled until named. */
export const outline = defineObject(
    {
        name: "outline",
        plural: "outlines",
        title: t`${plural(argument("count"), { one: "outline", other: "outlines" })}`,
        scope: space,
        fields: {
            /** The principal who created the outline. */
            owner: field.subject().caller(),
            /** The title, absent until named. */
            title: field.string().optional(),
            /** The outline's goal, absent until set. */
            goal: field.string().optional(),
        },
        access: { permissions: { create: through("scope", "manage") } },
        traits: [
            nested({ in: "self", optional: true, add: "write" }),
            shareable({}),
            tracked({ by: "write", session: { minutes: 1 } }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        update: method.update({ fields: ["title", "goal"] }),
    }),
    { package: NOTES },
);

/** Meetings, each at a time, repeating or on a whole day. */
export const meeting = defineObject(
    {
        name: "meeting",
        plural: "meetings",
        title: t`${plural(argument("count"), { one: "meeting", other: "meetings" })}`,
        scope: space,
        fields: {
            /** The principal who created the meeting. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** When it takes place. */
            when: field.variant({
                timed: {
                    title: t`At a time`,
                    members: {
                        startsAt: field.time(),
                        endsAt: field.time(),
                        zone: field.string(TimeZone),
                    },
                },
                days: {
                    title: t`All day`,
                    members: { startsOn: field.date(), endsOn: field.date() },
                },
            }),
            /** When it repeats, absent for a meeting that happens once. */
            repeat: field.json(Repeat).optional(),
            /** Whether it takes place. */
            status: field.state({
                initial: "planned",
                final: ["cancelled"],
                states: { planned: { title: t`Planned` }, cancelled: { title: t`Cancelled` } },
                transitions: {
                    cancel: { from: ["planned"], to: "cancelled", permission: "write" },
                },
            }),
        },
        access: { permissions: { create: through("scope", "manage") } },
        traits: [
            shareable({}),
            tracked({ by: "read" }),
            timed({
                in: "when",
                kinds: {
                    timed: { start: "startsAt", end: "endsAt", zone: "zone" },
                    days: { start: "startsOn", end: "endsOn" },
                },
                repeat: "repeat",
            }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "manage" }),
    }),
    { package: NOTES },
);

/** Agendas of talks, which people are reminded of as a whole. */
export const agenda = defineObject(
    {
        name: "agenda",
        plural: "agendas",
        title: t`${plural(argument("count"), { one: "agenda", other: "agendas" })}`,
        scope: space,
        fields: {
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        attachments: [reminder.attach({ by: "read" })],
        access: { permissions: { create: through("scope", "manage") } },
        traits: [shareable({}), tracked({ by: "read" })],
    },
    (method) => ({ create: method.create() }),
    { package: NOTES },
);

/** Talks on an agenda, each at a time. */
export const talk = defineObject(
    {
        name: "talk",
        plural: "talks",
        title: t`${plural(argument("count"), { one: "talk", other: "talks" })}`,
        scope: space,
        fields: {
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** When it starts. */
            startsAt: field.time(),
        },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: agenda, delete: "cascade", add: "write", move: "write" }),
            tracked({ by: "read" }),
            timed({ start: "startsAt" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write", fields: ["startsAt"] }),
    }),
    { package: NOTES },
);

/** The documents' calls: approving and answering one. */
const documentServer: ObjectServer<typeof document> = {
    methods: {
        approve: async (call) => call.update({ approvedBy: Subject.object(call.caller.subject) }),
        answer: async (call) => call.update({ reply: call.input.text }),
    },
};

/** The jobs' controller. */
const jobServer: ObjectServer<typeof job> = {
    controllers: [
        {
            name: "run",
            when: { checkAt: { lte: now } },
            reconcile: async ({ rows, now: at, observe }) => {
                for (const row of rows) {
                    const isEnded = row.endsAt <= at;
                    await observe(job, row, {
                        decision: isEnded
                            ? { status: "true", reason: "Ended", message: "" }
                            : { status: "false", reason: "Failed", message: "" },
                        fields: { checkAt: isEnded ? null : row.endsAt },
                    });
                }
            },
        },
    ],
};

/** Write a message of the documents' package, which its catalogs translate. */
const write = t.withModule({ package: NOTES });

/** The headline of a change. */
export const changed = write`Document changed`;

/** The summary of a thread's changes. */
export const changes = write`${plural(argument("count"), { one: "# change", other: "# changes" })}`;

/** Reply to a document's thread from a notification. */
export const reply = defineAction(
    {
        name: "document.reply",
        title: t`Reply`,
        icon: "reply",
        input: { documents: selected(document), text: schema.string().min(1) },
        call: ({ documents, text }) => documents.prepare("answer", { text }),
    },
    { package: NOTES },
);

/** The placeholder of the field a reply is written in. */
export const replyField = write`Write a reply`;

/** The button sending a reply. */
export const replyButton = write`Send`;

/** Approve a document from a notification. */
export const approve = defineAction(
    {
        name: "document.approve",
        title: t`Approve`,
        icon: "check",
        input: { documents: selected(document) },
        call: ({ documents }) => documents.prepare("approve", {}),
    },
    { package: NOTES },
);

/** A document waits for the recipient's approval, answered from the notice. */
export const review = defineNotification(
    {
        name: "review",
        title: t`Review requests`,
        description: t`A document waits for your approval.`,
        icon: "eye",
        interruption: "timeSensitive",
        content: { title: write`Approval requested` },
        summary: write`${plural(argument("count"), { one: "# approval requested", other: "# approvals requested" })}`,
        actions: [
            { action: approve },
            {
                action: reply,
                text: { placeholder: replyField, button: replyButton },
            },
        ],
        on: {
            object: document,
            when: { field: "reviewer" },
            audience: { kind: "field", field: "reviewer", reason: "assigned" },
        },
    },
    { package: NOTES },
);

/** A document's title changed, sent to its participants in a summary or at once. */
export const edit = defineNotification(
    {
        name: "edit",
        title: t`Edits`,
        description: t`A document you follow changed.`,
        icon: "pencil",
        interruption: "active",
        content: { title: changed },
        summary: changes,
        on: {
            object: document,
            when: { field: "title" },
            audience: { kind: "subscribers", level: "participating", via: [] },
        },
    },
    { package: NOTES },
);

/** A document's publishing state, for its owner. */
export const status = defineNotification(
    {
        name: "status",
        title: t`Publishing status`,
        description: t`Where publishing your document stands.`,
        icon: "circle-dot",
        interruption: "passive",
        content: { title: write`Publishing` },
        summary: write`${plural(argument("count"), { one: "# publishing update", other: "# publishing updates" })}`,
        on: {
            object: document,
            when: { field: "state" },
            audience: { kind: "field", field: "owner", reason: "author" },
        },
    },
    { package: NOTES },
);

/** A document published, to everyone who reads it. */
export const release = defineNotification(
    {
        name: "release",
        title: t`Releases`,
        description: t`A document you read is published.`,
        icon: "megaphone",
        interruption: "active",
        content: { title: write`Published` },
        summary: write`${plural(argument("count"), { one: "# release", other: "# releases" })}`,
        on: {
            object: document,
            when: { field: "state", is: "published" },
            audience: { kind: "permission", permission: "read", reason: "subscribed" },
        },
    },
    { package: NOTES },
);

/** A draft assigned to the recipient. */
export const draftAssigned = defineNotification(
    {
        name: "draftAssigned",
        title: t`Assignments`,
        description: t`Someone assigns you a draft.`,
        icon: "user-plus",
        interruption: "active",
        content: { title: write`Assigned to you` },
        summary: write`${plural(argument("count"), { one: "# assignment", other: "# assignments" })}`,
        on: {
            object: draft,
            when: { field: "assignee" },
            audience: { kind: "field", field: "assignee", reason: "assigned" },
        },
    },
    { package: NOTES },
);

/** A draft done, to its participants and those following its folder. */
export const draftDone = defineNotification(
    {
        name: "draftDone",
        title: t`Done drafts`,
        description: t`A draft you take part in is done.`,
        icon: "circle-check",
        interruption: "passive",
        content: { title: write`Done` },
        summary: write`${plural(argument("count"), { one: "# done draft", other: "# done drafts" })}`,
        on: {
            object: draft,
            when: { field: "status", is: "done" },
            audience: { kind: "subscribers", level: "participating", via: ["folder"] },
        },
    },
    { package: NOTES },
);

/** A draft created in a folder the recipient follows. */
export const draftCreated = defineNotification(
    {
        name: "draftCreated",
        title: t`New drafts`,
        description: t`Someone creates a draft in a folder you follow.`,
        icon: "plus",
        interruption: "passive",
        content: { title: write`New draft` },
        summary: write`${plural(argument("count"), { one: "# new draft", other: "# new drafts" })}`,
        on: {
            object: draft,
            when: "create",
            audience: { kind: "subscribers", level: "all", via: ["folder"] },
        },
    },
    { package: NOTES },
);

/** Tells a draft's assignee that it is due within a day. */
export const draftDue = defineNotification(
    {
        name: "draftDue",
        title: t`Due drafts`,
        description: t`A draft assigned to you is due within a day.`,
        icon: "clock",
        interruption: "active",
        content: { title: write`Due soon` },
        summary: write`${plural(argument("count"), { one: "# due draft", other: "# due drafts" })}`,
        while: {
            object: draft,
            where: { status: "open", dueAt: { gt: now, lte: now.plus({ days: 1 }) } },
            audience: { kind: "field", field: "assignee", reason: "assigned" },
        },
    },
    { package: NOTES },
);

/** Tells a draft's assignee that it is overdue. */
export const draftOverdue = defineNotification(
    {
        name: "draftOverdue",
        title: t`Overdue drafts`,
        description: t`A draft assigned to you is overdue.`,
        icon: "clock",
        interruption: "active",
        content: { title: write`Overdue` },
        summary: write`${plural(argument("count"), { one: "# overdue draft", other: "# overdue drafts" })}`,
        while: {
            object: draft,
            where: { status: "open", dueAt: { lte: now } },
            audience: { kind: "field", field: "assignee", reason: "assigned" },
        },
    },
    { package: NOTES },
);

/** Tells a draft's assignee once the day to send it is over where they are. */
export const draftUnsent = defineNotification(
    {
        name: "draftUnsent",
        title: t`Unsent drafts`,
        description: t`The day to send a draft of yours is over.`,
        icon: "clock",
        interruption: "active",
        content: { title: write`Not sent` },
        summary: write`${plural(argument("count"), { one: "# unsent draft", other: "# unsent drafts" })}`,
        while: {
            object: draft,
            where: { status: "open", sendOn: { lt: now.date() } },
            audience: { kind: "field", field: "assignee", reason: "assigned" },
        },
    },
    { package: NOTES },
);

/** Tells everyone who may write a draft while it waits for one of them. */
export const draftWaiting = defineNotification(
    {
        name: "draftWaiting",
        title: t`Waiting drafts`,
        description: t`A draft waits for you.`,
        icon: "hourglass",
        interruption: "active",
        content: { title: write`Waiting for you` },
        summary: write`${plural(argument("count"), { one: "# waiting draft", other: "# waiting drafts" })}`,
        while: {
            object: draft,
            where: { isWaiting: true },
            audience: { kind: "permission", permission: "write", reason: "requested" },
        },
    },
    { package: NOTES },
);

/** Tells a folder's owner of the open drafts others left in it. */
export const folderOpen = defineNotification(
    {
        name: "folderOpen",
        title: t`Open drafts`,
        description: t`Drafts of others are open in a folder of yours.`,
        icon: "inbox",
        interruption: "passive",
        content: { title: write`${argument("actor")} left drafts` },
        summary: write`${plural(argument("count"), { one: "# open draft", other: "# open drafts" })}`,
        while: {
            object: folder,
            rows: { object: draft, by: "folder", where: { status: "open" } },
            audience: { kind: "field", field: "owner", reason: "participating" },
        },
    },
    { package: NOTES },
);

/** Any change of a followed folder. */
export const folderChanged = defineNotification(
    {
        name: "folderChanged",
        title: t`Changed folders`,
        description: t`A folder you follow changes.`,
        icon: "folder",
        interruption: "passive",
        content: { title: write`Changed` },
        summary: write`${plural(argument("count"), { one: "# changed folder", other: "# changed folders" })}`,
        on: {
            object: folder,
            when: "change",
            audience: { kind: "subscribers", level: "all", via: [] },
        },
    },
    { package: NOTES },
);

/** Tells a job's owner that it failed, until it ends. */
export const jobFailed = defineNotification(
    {
        name: "jobFailed",
        title: t`Failed jobs`,
        description: t`A job of yours failed.`,
        icon: "circle-alert",
        interruption: "active",
        content: { title: write`Failed` },
        summary: write`${plural(argument("count"), { one: "# failed job", other: "# failed jobs" })}`,
        while: {
            object: job,
            where: { failedAt: { isNotNull: true } },
            audience: { kind: "field", field: "owner", reason: "author" },
        },
    },
    { package: NOTES },
);

/** Every notification the documents application declares. */
export const notifications = [
    review,
    edit,
    status,
    release,
    draftAssigned,
    draftDone,
    draftCreated,
    draftDue,
    draftOverdue,
    draftUnsent,
    draftWaiting,
    folderOpen,
    folderChanged,
    jobFailed,
];

/** The documents' package's German catalog, which its build ships. */
const NOTES_CATALOG: Catalog = {
    package: NOTES.id,
    locale: "de",
    messages: {
        [replyField.id]: "Antwort schreiben",
        [replyButton.id]: "Senden",
        [changed.id]: "Dokument geändert",
        [changes.id]:
            ".input {$count :number}\n.match $count\none {{{$count} Änderung}}\n* {{{$count} Änderungen}}",
    },
};

/** The documents package's handle. */
export const notesPackage = definePackage(
    {
        ...testIdentity,
        objects: [document, folder, draft, job, journal, shelf, outline, meeting, agenda, talk],
    },
    { package: NOTES },
);

/** The documents package's server. */
export const notesServer = defineServer(notesPackage, {
    objects: { document: documentServer, job: jobServer },
});

/** Write the documents' build: its package, notifications and German catalog, on notification. */
export function openNotesBuild(crypto: Crypto, notification: BuildReader): Promise<BuildReader> {
    return testBuild(notesPackage, crypto, {
        dependencies: [notification],
        declared: notifications.map((declared) => ({
            kind: "notification",
            kindPackageId: notificationPackage.id,
            name: declared.name,
            description: declared.describe(),
        })),
        files: new Map([
            ["locale/de.json", new TextEncoder().encode(JSON.stringify(NOTES_CATALOG))],
        ]),
    });
}

/** Build the call replacing a document's text with mentions of people, then a text. */
export function remark(
    scope: { readonly spaceId: Identifier<"space"> },
    id: Identifier<"document">,
    text: string,
    mentions: readonly Subject[],
    into: "body" | "remarks" = "body",
) {
    const nodes = mentions.flatMap((value, index) => [
        ...(index === 0 ? [] : [{ text: " " }]),
        { node: { type: "mention" as const, value } },
    ]);

    return document.call("replace", {
        ...scope,
        id,
        field: into,
        text: [...nodes, { text }],
        run: `remark ${text}`,
    });
}

/** Refer to a document as its attachments' parent. */
export function documentParent(id: string) {
    return {
        parent: { packageId: document.policy.definition.packageId, type: document.name, id },
    };
}
