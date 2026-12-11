import { space, user } from "@destack/account/object";
import { principal, relation, union } from "@destack/access";
import { argument, type Catalog, plural, t } from "@destack/locale";
import {
    activity,
    defineAction,
    defineObject,
    definePackage,
    field,
    selected,
    tracked,
} from "@destack/object";
import { implementPackage } from "@destack/object/server";
import { testBuild, testIdentity } from "@destack/object/test";
import type { Crypto } from "@destack/environment";
import { PackageVersion } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { defineNotification } from "../declare/index.ts";
import { notice, announcement, subscription } from "../object/index.ts";
import notificationPackage from "../package.ts";
import { shareable } from "@destack/object";

/** The documents application, whose calls notify the people sharing its documents. */
export const NOTES = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-000000000002",
    name: "@alice/notes",
    version: "2026.9.0",
});

/** A remark on a document: its text and the principals it mentions. */
const Remark = schema.object({
    /** The text. */
    text: schema.string().min(1),
    /** The principals mentioned. */
    mentions: schema.array(Subject),
});

/** Documents their owner shares with editors and viewers, taking notices. */
export const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "Document", other: "Documents" })}`,
        scope: space,
        fields: {
            /** The principal who created the document. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** The principal who approved it, absent until approved. */
            approvedBy: field.subject().optional(),
        },
        attachments: [
            notice.attach({ by: "read" }),
            announcement.attach({ by: "read" }),
            subscription.attach({ by: "read" }),
        ],
        access: {
            relations: {
                editor: { subjects: [principal.user] },
                viewer: { subjects: [principal.user] },
            },
            permissions: {
                read: union(relation("owner"), relation("editor"), relation("viewer")),
                write: union(relation("owner"), relation("editor")),
                manage: relation("owner"),
            },
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title"] }),
        remark: method.mutation({ title: t`Remark`, permission: "read", input: Remark }),
        reply: method.mutation({
            title: t`Reply`,
            permission: "read",
            input: schema.object({ text: schema.string().min(1) }),
        }),
        publish: method.mutation({
            title: t`Publish`,
            permission: "write",
            input: schema.object({ state: schema.enum(["publishing", "published", "failed"]) }),
        }),
        request: method.mutation({
            title: t`Request`,
            permission: "write",
            input: schema.object({ reviewer: Subject }),
        }),
        approve: method.mutation({ title: t`Approve`, permission: "write" }),
        edit: method.mutation({
            title: t`Edit`,
            permission: "write",
            input: schema.object({ summary: schema.string() }),
        }),
        broadcast: method.mutation({
            title: t`Broadcast`,
            permission: "manage",
            input: schema.object({
                audience: schema.enum(["subscribers", "members", "editors"]),
                excluded: schema.array(Subject).exactOptional(),
            }),
        }),
    }),
    { package: NOTES },
);

/** Journals that record their owner's sessions of changes, without taking change notices. */
export const journal = defineObject(
    {
        name: "journal",
        plural: "journals",
        title: t`${plural(argument("count"), { one: "Journal", other: "Journals" })}`,
        scope: space,
        fields: {
            /** The principal who created the journal. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        access: { permissions: { manage: relation("owner") } },
        traits: [tracked({ by: "manage", activity, session: { minutes: 1 } })],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title"] }),
        update: method.update({ permission: "manage", fields: ["title"] }),
    }),
    { package: NOTES },
);

/** Drafts that record their editors' sessions of changes. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "Draft", other: "Drafts" })}`,
        scope: space,
        fields: {
            /** The principal who created the draft. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
        },
        attachments: [
            notice.attach({ by: "read" }),
            announcement.attach({ by: "read" }),
            subscription.attach({ by: "read" }),
        ],
        access: {
            relations: { editor: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("owner"), relation("editor")),
                write: union(relation("owner"), relation("editor")),
                manage: relation("owner"),
            },
        },
        traits: [
            shareable({ by: "manage" }),
            tracked({ by: "write", activity, session: { minutes: 1 } }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title"] }),
        update: method.update({ fields: ["title"] }),
    }),
    { package: NOTES },
);

/** The documents' calls, which notify the people sharing a document. */
export const documentHandlers = document.implement({
    methods: {
        remark: async (call) => {
            // notify the principals a remark mentions, as its author's profile names them
            const { text, mentions } = call.input;
            const author = call.caller.subject;
            const profile = await call
                .read(user)
                .findFirst({ where: { id: user.identifier(author.id) } });
            await call.mutate(call.caller, [
                mention.call({
                    source: call.reference(),
                    recipients: mentions,
                    reason: "mention",
                    payload: {
                        author: present(profile, `the profile of ${author.id}`).name,
                        excerpt: text,
                    },
                }),
            ]);

            return call.target;
        },
        reply: async (call) => {
            // remark with the reply's text, mentioning no one
            await call.mutate(call.caller, [
                document.call("remark", {
                    id: call.target.id,
                    text: call.input.text,
                    mentions: [],
                }),
            ]);

            return call.target;
        },
        publish: async (call) => {
            // tell the owner the latest publishing state
            const { state } = call.input;
            await call.mutate(call.caller, [
                status.call({
                    source: call.reference(),
                    recipients: [call.target.owner],
                    reason: "author",
                    payload: { state },
                    key: "publishing",
                }),
            ]);

            return call.target;
        },
        request: async (call) => {
            // ask a reviewer for approval
            const { reviewer } = call.input;
            await call.mutate(call.caller, [
                review.call({
                    source: call.reference(),
                    recipients: [reviewer],
                    reason: "assigned",
                    payload: { title: call.target.title },
                    key: "review",
                }),
            ]);

            return call.target;
        },
        approve: async (call) => call.update({ approvedBy: Subject.object(call.caller.subject) }),
        edit: async (call) => {
            // tell the document's subscribers about the change
            const { summary } = call.input;
            await call.mutate(call.caller, [
                change.call({
                    source: call.reference(),
                    audience: { kind: "subscribers" },
                    payload: { summary },
                }),
            ]);

            return call.target;
        },
        broadcast: async (call) => {
            // announce the document to its subscribers, the space's members or its editors
            const { audience, excluded } = call.input;
            await call.mutate(call.caller, [
                change.call({
                    source: call.reference(),
                    audience:
                        audience === "editors"
                            ? { kind: "permission", permission: "write", reason: "mention" }
                            : audience === "members"
                              ? { kind: "members", reason: "mention" }
                              : { kind: "subscribers" },
                    payload: { summary: `${call.target.title} is out` },
                    ...(excluded === undefined ? {} : { excluded }),
                }),
            ]);

            return call.target;
        },
    },
});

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
        input: { documents: selected(document), text: schema.string().min(1) },
        call: ({ documents, text }) => documents.prepare("reply", { text }),
    },
    { package: NOTES },
);

/** Approve a document from a notification. */
export const approve = defineAction(
    {
        name: "document.approve",
        title: t`Approve`,
        input: { documents: selected(document) },
        call: ({ documents }) => documents.prepare("approve", {}),
    },
    { package: NOTES },
);

/** Someone mentions the recipient in a remark to answer from the notice. */
export const mention = defineNotification(
    {
        name: "mention",
        title: t`Mentions`,
        description: t`Someone mentions you in a remark.`,
        payload: schema.object({ author: schema.string(), excerpt: schema.string().max(280) }),
        interruption: "active",
        preference: { channels: ["desktop", "push", "email"], delivery: "immediate" },
        content: {
            title: write`${argument("author")} mentioned you`,
            body: write`${argument("excerpt")}`,
        },
        summary: write`${plural(argument("count"), { one: "# mention", other: "# mentions" })}`,
        actions: [{ action: reply, text: { placeholder: "Reply", button: "Send" } }],
    },
    { package: NOTES },
);

/** A document waits for the recipient's approval through a focus. */
export const review = defineNotification(
    {
        name: "review",
        title: t`Review requests`,
        description: t`A document waits for your approval.`,
        payload: schema.object({ title: schema.string() }),
        interruption: "timeSensitive",
        preference: { channels: ["desktop", "push", "email"], delivery: "immediate" },
        content: { title: write`Approval requested`, body: write`${argument("title")}` },
        summary: write`${plural(argument("count"), { one: "# approval requested", other: "# approvals requested" })}`,
        actions: [{ action: approve }],
    },
    { package: NOTES },
);

/** A document changed, sent to recipients in a summary or at once. */
export const change = defineNotification(
    {
        name: "change",
        title: t`Changes`,
        description: t`A document you follow changed.`,
        payload: schema.object({ summary: schema.string() }),
        interruption: "active",
        preference: { channels: ["desktop", "push", "email"], delivery: "immediate" },
        content: { title: changed, body: write`${argument("summary")}` },
        summary: changes,
    },
    { package: NOTES },
);

/** A document's publishing status, replaced by each later status. */
export const status = defineNotification(
    {
        name: "status",
        title: t`Publishing status`,
        description: t`Where publishing a document stands.`,
        payload: schema.object({ state: schema.enum(["publishing", "published", "failed"]) }),
        interruption: "passive",
        preference: { channels: ["desktop", "push"], delivery: "immediate" },
        content: { title: write`Publishing`, body: write`${argument("state")}` },
        summary: write`${plural(argument("count"), { one: "# publishing update", other: "# publishing updates" })}`,
    },
    { package: NOTES },
);

/** Every notification the documents application declares. */
export const notifications = [mention, review, change, status];

/** The documents' package's German catalog, which its build ships. */
const NOTES_CATALOG: Catalog = {
    package: NOTES.id,
    locale: "de",
    messages: {
        [changed.id]: "Dokument geändert",
        [changes.id]:
            ".input {$count :number}\n.match $count\none {{{$count} Änderung}}\n* {{{$count} Änderungen}}",
    },
};

/** The documents package's handle. */
export const notesPackage = definePackage(
    { ...testIdentity, objects: [document, draft, journal] },
    { package: NOTES },
);

/** The documents package's server. */
export const notesServer = implementPackage(notesPackage, { objects: [documentHandlers] });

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

/** Refer to a document as its attachments' parent. */
export function documentParent(id: string) {
    return {
        parent: { packageId: document.policy.definition.packageId, type: document.name, id },
    };
}
