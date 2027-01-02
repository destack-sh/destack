import checkpointHandler from "./checkpoint.handler.ts";
import {
    testSimulation,
    testEvents,
    serversOf,
    testBlobs,
    testIdentity,
    TestObjectStore,
} from "../test/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { PackageVersion } from "@destack/package";
import { TaskGroup } from "@destack/environment";
import { definePackage } from "../declare/package.ts";
import { type Call, RequestId, Scope, Subject } from "@destack/sync";
import { ObjectRemote } from "../client/index.ts";
import { expect, expectTypeOf, onTestFinished, refusal, test } from "@destack/test";
import {
    anyone,
    Contact,
    principal,
    relation,
    type RolePermission,
    through,
    union,
    Role,
} from "@destack/access";
import { asc, type Condition, defineDatabase, eq, Expression, type LogPosition } from "@destack/db";
import { TEST_SCOPE, TestDatabase } from "@destack/db/test";
import { present, schema, Identifier } from "@destack/schema";
import {
    Revision,
    revision,
    REVISION_TIMELINE,
    type CallableName,
    checkpoint,
    defineObject,
    field,
    type ObjectType,
    tablesOf,
    nested,
    presentable,
    shareable,
    textChunk,
    tracked,
    archivable,
    trashable,
} from "../index.ts";
import type { TextEdit } from "../sequence/index.ts";
import { user } from "../../tests/fixture/schema.ts";
import { LANES } from "../test/lane.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { subjectContext, testCallKey, testServerContext } from "@destack/object/test";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import objectPackage from "../package.ts";
import { relationship } from "../access/relationship.ts";
import { role, rolePermission } from "../access/role.ts";
import { argument, Localization, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { REVISION_MESSAGES, RevisionShare } from "./line.ts";
import { RelationGraph } from "../query/query.ts";
import type { ReadMoment } from "../replica/replica.ts";
import * as audit from "../audit/index.ts";

/** The space containing the pages. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000007");

/** A minute in milliseconds, the step between the test's changes. */
const MINUTE = 60_000;

/** Pages with history that their owner and editors write. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            body: field.string().labeled(t.context("label")`body`),
        },
        attachments: [checkpoint.attach({ by: "write" })],
        traits: [
            presentable({ title: "title" }),
            shareable({ isPublic: true }),
            tracked({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** Proposals that editors write, their budget only for those who manage them. */
const proposal = defineObject(
    {
        name: "proposal",
        plural: "proposals",
        title: t`${plural(argument("count"), { one: "proposal", other: "proposals" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            budget: field
                .integer()
                .guardWrite("manage")
                .labeled(t.context("label")`budget`),
        },
        traits: [
            presentable({ title: "title" }),
            shareable({ isPublic: true }),
            tracked({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** The predefined roles as a share records them. */
const roles = {
    viewer: { id: Role.VIEWER.id, name: "Viewer" },
    editor: { id: Role.EDITOR.id, name: "Editor" },
};

/** Binders that count the papers a reader sees in them. */
const binder = defineObject(
    {
        name: "binder",
        plural: "binders",
        title: t`${plural(argument("count"), { one: "binder", other: "binders" })}`,
        scope: space,
        fields: { title: field.string(), paperCount: field.rollup("count", "papers") },
        attachments: [checkpoint.attach({ by: "write" })],
        traits: [shareable({ isPublic: true }), tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** Papers of a binder, each shared on its own. */
const paper = defineObject(
    {
        name: "paper",
        plural: "papers",
        title: t`${plural(argument("count"), { one: "paper", other: "papers" })}`,
        scope: space,
        fields: {
            binder: field.reference(binder, { delete: "cascade" }).local().inverse("papers"),
            title: field.string(),
        },
        traits: [shareable({ isPublic: true }), tracked({ by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** Documents with a text body and history, as Pages' pages. */
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            body: field.text().labeled(t.context("label")`body`),
        },
        access: {
            relations: { editor: { subjects: [user, anyone.all()] } },
            permissions: {
                read: union(relation("owner"), relation("editor")),
                write: union(relation("owner"), relation("editor")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [shareable({ by: "manage" }), tracked({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

/** Boards whose history holds their cards, as a canvas's holds its shapes. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [tracked({ by: "write" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        copy: method.copy(),
    }),
);

/** Cards on a board, part of its history. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            board: field
                .reference(board, { delete: "cascade", history: true })
                .local()
                .inverse("cards"),
            label: field.string(),
            note: field.text(),
        },
        access: {
            permissions: { read: through("board", "read"), write: through("board", "write") },
        },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
    }),
);

/** Stickers of a board on a ticket and beside another, part of the board's history. */
const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "sticker", other: "stickers" })}`,
        scope: space,
        fields: {
            board: field
                .reference(board, { delete: "cascade", history: true })
                .local()
                .inverse("stickers"),
            ticket: field.reference((): ObjectType => ticket, { delete: "cascade" }).local(),
            beside: field
                .reference((): ObjectType => ticket, { delete: "null" })
                .local()
                .optional(),
            origin: field.reference((): ObjectType => ticket, { delete: "keep" }).local(),
            label: field.string(),
        },
        constraints: { label: { kind: "index", on: ["scope", "label"], unique: true } },
        access: {
            permissions: { read: through("board", "read"), write: through("board", "write") },
        },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
    }),
);

/** Goals nested in a board, part of its history. */
const goal = defineObject(
    {
        name: "goal",
        plural: "goals",
        title: t`${plural(argument("count"), { one: "goal", other: "goals" })}`,
        scope: space,
        fields: { label: field.string() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [nested({ in: board, delete: "cascade", add: "write", history: true })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** Tickets with history that their owner trashes, restores, archives and unarchives. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            views: field
                .integer()
                .default(0)
                .labeled(t.context("label")`views`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            presentable({ title: "title" }),
            tracked({ by: "write", except: ["views"] }),
            trashable({ by: "write" }),
            archivable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        retitle: method.mutation({
            permission: "write",
            input: schema.object({ title: schema.string() }),
        }),
    }),
).implement({
    methods: {
        // write the title through the ticket's update
        retitle: async (call) => {
            const input = { id: call.id, title: call.input.title };
            await call.mutate(call.caller, [ticket.record("update", input, call.scope)]);

            return call.target;
        },
    },
});

/** Badges of a person, whose history outlives them, except the drafts. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            title: field.string().labeled(t.context("label")`title`),
            uses: field.integer().default(0),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            tracked({
                by: "write",
                except: ["owner", "uses"],
                where: { NOT: { title: { startsWith: "draft" } } },
                isPermanent: true,
            }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        delete: method.delete(),
    }),
);

test("group and revert revisions", async () => {
    const { storage, call, as, at } = await servePages();

    // create, share and edit a page in one session
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const host = {
        parent: { packageId: page.policy.definition.packageId, type: "page", id: created.id },
    };
    const beforeGrant = await storage.database.log.position();
    await at(1 * MINUTE);
    await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    await call(page, "update", { id: created.id, body: "outline" });

    // write it as bob and as alice again once her session ended
    as(users.bob);
    await at(2 * MINUTE);
    await call(page, "update", { id: created.id, title: "Roadmap" });
    as(users.alice);
    await at(30 * MINUTE);
    await call(page, "update", { id: created.id, body: "final" });

    // list the creation, then one revision per session
    const listed = await call(revision, "list", {});
    const sessions = listed.items.toSorted((left, right) => left.startedAt - right.startedAt);
    expect(
        sessions.map((session) => ({
            caller: session.caller,
            kind: session.kind,
            startedAt: session.startedAt,
            endedAt: session.endedAt,
            fields: session.fields,
            changes: session.changes,
        })),
    ).toEqual([
        {
            caller: principal.user.reference("universe", users.alice),
            kind: "create",
            startedAt: 0,
            endedAt: 0,
            fields: {
                owner: { before: null, after: principal.user.reference("universe", users.alice) },
                title: { before: null, after: "Plan" },
                body: { before: null, after: "draft" },
                access: { before: null, after: "open" },
            },
            changes: 1,
        },
        {
            caller: principal.user.reference("universe", users.alice),
            kind: "grant",
            startedAt: 1 * MINUTE,
            endedAt: 1 * MINUTE,
            fields: {},
            changes: 1,
        },
        {
            caller: principal.user.reference("universe", users.alice),
            kind: "update",
            startedAt: 1 * MINUTE,
            endedAt: 1 * MINUTE,
            fields: { body: { before: "draft", after: "outline" } },
            changes: 1,
        },
        {
            caller: principal.user.reference("universe", users.bob),
            kind: "update",
            startedAt: 2 * MINUTE,
            endedAt: 2 * MINUTE,
            fields: { title: { before: "Plan", after: "Roadmap" } },
            changes: 1,
        },
        {
            caller: principal.user.reference("universe", users.alice),
            kind: "update",
            startedAt: 30 * MINUTE,
            endedAt: 30 * MINUTE,
            fields: { body: { before: "outline", after: "final" } },
            changes: 1,
        },
    ]);

    // read the page before each later session, and find nothing before it existed
    const read = async (position: LogPosition) => {
        const row = await call(page, "get", { id: created.id, at: position });

        return [row.title, row.body];
    };
    const [first, , , second, third] = sessions;
    if (first === undefined || second === undefined || third === undefined) {
        throw new TypeError("the page's history has fewer than five sessions");
    }
    expect([await read(second.from), await read(third.from)]).toEqual([
        ["Plan", "outline"],
        ["Roadmap", "outline"],
    ]);
    expect(await refusal(read(first.from))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${created.id}' not found`,
    ]);

    // list the pages at a position as each caller could read them then and now
    const titles = async (position: LogPosition) =>
        (await call(page, "list", { at: position })).items.map((item) => item.title);
    const aliceListed = await titles(beforeGrant);
    as(users.bob);
    const bobListed = await titles(beforeGrant);
    expect([aliceListed, bobListed]).toEqual([["Plan"], []]);

    // find nothing for bob before he was granted the page, nor for carol ever
    expect(await refusal(read(beforeGrant))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${created.id}' not found`,
    ]);
    expect(await read(third.from)).toEqual(["Roadmap", "outline"]);
    as(users.carol);
    expect(await refusal(read(third.from))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `page '${created.id}' not found`,
    ]);

    // create a named checkpoint and read the page at it
    as(users.alice);
    const named = await call(checkpoint, "create", { ...host, title: "Final" });
    expect([named.createdBy, await read(named.position)]).toEqual([
        principal.user.reference("universe", users.alice),
        ["Roadmap", "final"],
    ]);

    // revert to before bob's session
    await call(page, "revert", { id: created.id, at: second.from });
    const reverted = await call(page, "get", { id: created.id });
    expect([reverted.title, reverted.body]).toEqual(["Plan", "outline"]);
    // record the revert as its own session after alice's edit
    const latest = await call(revision, "list", {});
    expect(
        latest.items
            .filter((item) => item.endedAt === 30 * MINUTE)
            .map(({ kind, changes, fields }) => ({ kind, changes, fields })),
    ).toEqual([
        { kind: "update", changes: 1, fields: { body: { before: "outline", after: "final" } } },
        {
            kind: "revert",
            changes: 1,
            fields: {
                body: { before: "final", after: "outline" },
                title: { before: "Roadmap", after: "Plan" },
            },
        },
    ]);
});

test("read a page at a version", async () => {
    // edit a page, name the result, then edit it and another page
    const { storage, call, as, at } = await servePages();
    const plan = await call(page, "create", { title: "Plan", body: "draft" });
    await at(30 * MINUTE);
    await call(page, "update", { id: plan.id, body: "notes" });
    const unmarked = await storage.database.log.position();
    await call(page, "update", { id: plan.id, body: "outline" });
    const parent = { packageId: page.policy.definition.packageId, type: "page", id: plan.id };
    const named = await call(checkpoint, "create", { parent, title: "Outline" });
    await at(60 * MINUTE);
    await call(page, "update", { id: plan.id, title: "Roadmap" });
    const other = await call(page, "create", { title: "Budget", body: "" });

    // read the page as each of its revisions left it, and at the checkpoint
    const revisionsOf = async (id: string) =>
        (await call(revision, "list", { where: { parent: { id } } })).items.toSorted(
            (one, next) => one.startedAt - next.startedAt,
        );
    const sessions = await revisionsOf(plan.id);
    const read = async (moment: ReadMoment) => {
        const row = await call(page, "get", { id: plan.id, at: moment });

        return [row.title, row.body];
    };
    const versions = async () =>
        await Promise.all([...sessions.map(({ id }) => id), named.id].map((id) => read(id)));
    const expected = [
        ["Plan", "draft"],
        ["Plan", "outline"],
        ["Roadmap", "outline"],
        ["Plan", "outline"],
    ];
    expect(await versions()).toEqual(expected);

    // list the pages at the checkpoint and at a revision
    const list = async (moment: ReadMoment) =>
        (await call(page, "list", { at: moment })).items.map(({ title }) => title);
    const first = present(sessions[0], "the creation").id;
    expect([await list(named.id), await list(first)]).toEqual([["Plan"], ["Plan"]]);

    // refuse a revision of another page, and an unknown one
    const foreign = present((await revisionsOf(other.id))[0], "the other creation").id;
    const unknown = revision.identifier("revision-01996ab0-0000-7000-8000-00000000dead");
    expect([await refusal(read(foreign)), await refusal(read(unknown))]).toEqual([
        [
            "BAD_REQUEST",
            "VERSION_INVALID",
            `version '${foreign}' is invalid: it is of another object`,
        ],
        ["NOT_FOUND", "VERSION_NOT_FOUND", `revision '${unknown}' not found`],
    ]);

    // refuse a reader without access to the page in the same words
    as(users.carol);
    expect([await refusal(read(first)), await refusal(read(named.id))]).toEqual([
        ["NOT_FOUND", "VERSION_NOT_FOUND", `revision '${first}' not found`],
        ["NOT_FOUND", "VERSION_NOT_FOUND", `checkpoint '${named.id}' not found`],
    ]);

    // compact the log, which keeps the versions but no other position
    as(users.alice);
    const now = 60 * MINUTE;
    await storage.database.log.compact(now + 1, now);
    expect(await versions()).toEqual(expected);
    expect(await refusal(read(unmarked))).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        `changes after '${unmarked.sequence}' not found: they were compacted, so list the tables again`,
    ]);
});

test("list full pages at a version", async () => {
    // share five of six pages with bob, one of them after a version, and take one back since
    const { storage, call, as, at } = await servePages();
    const titles = ["A", "B", "C", "D", "E", "F"];
    const pages = new Map<string, Identifier<"page">>();
    for (const title of titles) {
        const { id } = await call(page, "create", { title, body: "" });
        pages.set(title, page.identifier(id));
    }
    const pageOf = (title: string) => present(pages.get(title), `page '${title}'`);
    const share = (title: string) =>
        call(relationship, "create", {
            object: page.reference(spaceId, pageOf(title)),
            role: Role.EDITOR,
            subject: principal.user.reference("universe", users.bob),
        });
    const back = await share("B");
    for (const title of ["A", "D", "F"]) {
        await share(title);
    }
    const parent = { packageId: page.policy.definition.packageId, type: "page", id: pageOf("A") };
    const named = await call(checkpoint, "create", { parent, title: "Shared" });
    await at(30 * MINUTE);
    await share("C");
    await call(relationship, "delete", { id: back.id });
    await call(page, "update", { id: pageOf("D"), title: "Later" });

    // read bob's pages at the version two by two, each but the last with a cursor
    as(users.bob);
    const read = async () => {
        const titled: string[][] = [];
        let cursor: string | null | undefined;
        while (cursor !== null) {
            const listed = await call(page, "list", {
                at: named.id,
                orderBy: { title: "asc" },
                limit: 2,
                ...(cursor === undefined ? {} : { cursor }),
            });
            titled.push(listed.items.map(({ title }) => title));
            cursor = listed.cursor;
        }

        return titled;
    };
    const before = await read();
    await storage.database.log.compact(30 * MINUTE + 1, 30 * MINUTE);
    expect([before, await read()]).toEqual([
        [["A", "D"], ["F"]],
        [["A", "D"], ["F"]],
    ]);
});

test("count what the caller sees at a version", async () => {
    // share a binder and two of its three papers with bob
    const { storage, call, as, at } = await servePages();
    const { id } = await call(binder, "create", { title: "Taxes" });
    const bob = { role: Role.EDITOR, subject: principal.user.reference("universe", users.bob) };
    const file = (title: string) => call(paper, "create", { binder: { id }, title });
    const [first, second, third] = [await file("First"), await file("Second"), await file("Third")];
    const shared = async (object: { readonly id: string }) =>
        await call(relationship, "create", { object: paper.reference(spaceId, object.id), ...bob });
    await call(relationship, "create", { object: binder.reference(spaceId, id), ...bob });
    await shared(first);
    const back = await shared(second);

    // name the version, then take one paper back, share the other and file a fourth
    const parent = { packageId: binder.policy.definition.packageId, type: "binder", id };
    const { id: version } = await call(checkpoint, "create", { parent, title: "Filed" });
    await at(30 * MINUTE);
    await call(relationship, "delete", { id: back.id });
    await shared(third);
    await shared(await file("Fourth"));

    // count bob's papers at the version and now
    as(users.bob);
    const counts = async () => {
        const past = await call(binder, "list", { at: version });
        const now = await call(binder, "list", {});

        return [past, now].map((listed) => listed.items.map(({ paperCount }) => paperCount));
    };
    const before = await counts();
    await storage.database.log.compact(30 * MINUTE + 1, 30 * MINUTE);
    expect([before, await counts()]).toEqual([
        [[1], [3]],
        [[1], [3]],
    ]);
});

test("revert a board's cards after compaction", async () => {
    // add a card and a goal, then relabel both and add others in a later session
    const { storage, call, at } = await servePages();
    const created = await call(board, "create", { title: "Sprint" });
    const parent = { id: created.id };
    const kept = await call(card, "create", { board: parent, label: "One" });
    const aim = await call(goal, "create", { parent, label: "Ship" });
    await at(30 * MINUTE);
    await call(card, "update", { id: kept.id, label: "First" });
    await call(card, "create", { board: parent, label: "Two" });
    await call(goal, "update", { id: aim.id, label: "Launch" });
    await call(goal, "create", { parent, label: "Rest" });
    const { items } = await call(revision, "list", { where: { parent: { id: created.id } } });
    const later = items.find((item) => item.startedAt === 30 * MINUTE);
    const session = present(later, "the later session");
    const first = present(
        items.toSorted((one, next) => one.startedAt - next.startedAt).at(-2),
        "the session before",
    );

    // read the cards and goals as each session left them, before and after compaction
    const labels = async (moment: { readonly at?: Identifier<"revision"> }) => ({
        cards: (await call(card, "list", moment)).items.map(({ label }) => label).toSorted(),
        goals: (await call(goal, "list", moment)).items.map(({ label }) => label).toSorted(),
    });
    const read = async () => [await labels({ at: first.id }), await labels({ at: session.id })];
    const before = await read();
    await storage.database.log.compact(30 * MINUTE + 1, 30 * MINUTE);
    const after = await read();

    // return them to the earlier session
    await at(60 * MINUTE);
    const { relations } = await call(board, "revert", { id: created.id, at: first.id });
    const versions = [
        { cards: ["One"], goals: ["Ship"] },
        { cards: ["First", "Two"], goals: ["Launch", "Rest"] },
    ];
    expect({ before, after, relations, now: await labels({}) }).toEqual({
        before: versions,
        after: versions,
        relations: ["cards", "goals"],
        now: versions[0],
    });
});

test("record the times of older changes", async () => {
    // change the objects of a board an hour after the start, with the times of each change
    const { call, at, environment, store } = await servePages();
    await at(60 * MINUTE);
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const change = async (one: Call, [createdAt, updatedAt]: readonly [number, number]) => {
        const times = { createdAt: createdAt * MINUTE, updatedAt: updatedAt * MINUTE };
        await store.mutate(alice, { id: RequestId.create(environment), calls: [one] }, { times });
    };
    const timesOf = (row: { readonly createdAt: number; readonly updatedAt: number }) => [
        row.createdAt / MINUTE,
        row.updatedAt / MINUTE,
    ];

    // create a board, a later card and an earlier goal
    const id = Identifier.create("board", environment);
    const parent = { id };
    const scope = { spaceId };
    await change(board.call("create", { ...scope, id, title: "Sprint" }), [10, 20]);
    const read = async () => await call(board, "get", parent);
    const created = timesOf(await read());
    await change(card.call("create", { ...scope, board: parent, label: "One" }), [15, 30]);
    const later = timesOf(await read());
    await change(goal.call("create", { ...scope, parent, label: "Ship" }), [5, 6]);
    const earlier = timesOf(await read());
    const [one] = (await call(card, "list", {})).items;
    const [aim] = (await call(goal, "list", {})).items;

    // change the title earlier than the card, then in the future
    await change(board.call("update", { ...scope, id, title: "March" }), [25, 25]);
    const renamed = await read();
    await change(board.call("update", { ...scope, id, title: "April" }), [90, 90]);
    const { items } = await call(revision, "list", { where: { parent } });
    expect({
        created,
        later,
        earlier,
        children: [one, aim].map((row) => timesOf(present(row, "a child"))),
        renamed: [renamed.title, ...timesOf(renamed)],
        future: timesOf(await read()),
        sessions: items.map(({ startedAt }) => startedAt / MINUTE),
    }).toEqual({
        created: [10, 20],
        later: [10, 30],
        earlier: [10, 30],
        children: [
            [15, 30],
            [5, 6],
        ],
        renamed: ["March", 10, 30],
        future: [10, 60],
        sessions: [60, 60],
    });
});

test("end the revisions of one transaction together", () => {
    // start two at once, then a later one
    const ids = ["a", "b", "c"].map((digit) =>
        revision.identifier(`revision-01996ab0-0000-7000-8000-00000000000${digit}`),
    );
    const [one, two, last] = ids.map((id) => present(id, "a revision"));
    const revisions = [
        { id: present(one, "the first"), from: positionAt(1) },
        { id: present(two, "the second"), from: positionAt(1) },
        { id: present(last, "the last"), from: positionAt(4) },
    ];

    expect(Revision.ends(revisions)).toEqual(
        new Map([
            [present(two, "the second"), positionAt(4)],
            [present(one, "the first"), positionAt(4)],
        ]),
    );
});

/** Isolate a value from the words around it, as a rendered message does. */
function isolate(text: string): string {
    return `\u2068${text}\u2069`;
}

test("write each revision as lines of its labeled fields", async () => {
    // create a page, then change its fields and share it in later sessions
    const { call, at } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    await at(30 * MINUTE);
    await call(page, "update", { id: created.id, title: "Roadmap", body: "" });
    await at(60 * MINUTE);
    const bob = principal.user.reference("universe", users.bob);
    const granted = await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: bob,
    });
    await at(90 * MINUTE);
    await call(page, "update", { id: created.id, body: "notes" });
    await at(120 * MINUTE);
    await call(relationship, "delete", { id: granted.id });

    // write a creation as its event, each labeled field as a line, and a share by its subject,
    //  an empty value as none, the body too though the face leaves it out
    const listed = await call(revision, "list", {});
    const lines = listed.items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map((each) =>
            page.lines(each, {}).map((line) =>
                "field" in line
                    ? {
                          kind: line.kind,
                          field: line.field,
                          ...("before" in line ? { before: line.before, after: line.after } : {}),
                      }
                    : "subject" in line
                      ? { kind: line.kind, subject: line.subject }
                      : { kind: line.kind },
            ),
        );
    expect(lines).toEqual([
        [{ kind: "create" }],
        [
            { kind: "changed", field: "title", before: "Plan", after: "Roadmap" },
            { kind: "cleared", field: "body", before: "draft", after: "" },
        ],
        [{ kind: "grant", subject: bob }],
        [{ kind: "set", field: "body", before: "", after: "notes" }],
        [{ kind: "revoke", subject: bob }],
    ]);

    // render each line as text
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const title = (subject: Subject) => (Subject.same(subject, bob) ? "Bob" : subject.id);
    const texts = listed.items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map((each) =>
            page.lines(each, {}).map((line) => page.render(line, {}, localization, title)),
        );
    expect(texts).toEqual([
        [`created ${isolate("page")}`],
        [
            `changed ${isolate("title")} from ${isolate("Plan")} to ${isolate("Roadmap")}`,
            `cleared ${isolate("body")}`,
        ],
        [`shared with ${isolate("Bob")} as ${isolate("editor")}`],
        [`set ${isolate("body")} to ${isolate("notes")}`],
        [`stopped sharing with ${isolate("Bob")} as ${isolate("editor")}`],
    ]);

    // render a changed reference as an edit, as its value has no plain text
    const owner = principal.user.reference("universe", users.bob);
    const changed = {
        kind: "changed",
        message: { ...REVISION_MESSAGES.changed, values: { field: "owner" } },
        field: "owner",
        before: null,
        after: owner,
    } as const;
    expect(page.render(changed, {}, localization, title)).toBe(`edited ${isolate("owner")}`);

    // render an override of a field
    const override = {
        ...present(listed.items[0], "a revision"),
        kind: "override" as const,
        texts: [],
        fields: { title: { before: "Outline", after: "Roadmap" } },
    };
    expect(
        page.lines(override, {}).map((line) => page.render(line, {}, localization, title)),
    ).toEqual([`kept ${isolate("title")} ${isolate("Roadmap")} over ${isolate("Outline")}`]);

    // render an override of a text and of an unlabeled field
    const kept = [
        { body: { before: "draft", after: "notes" } },
        { owner: { before: null, after: owner } },
    ].map((fields) =>
        document
            .lines({ ...override, fields }, {})
            .map((line) => document.render(line, {}, localization, title)),
    );
    expect(kept).toEqual([
        [`kept ${isolate("body")} over another change`],
        [`kept ${isolate("document")} over another change`],
    ]);
});

test("record a link share as a grant to anyone", async () => {
    const { call } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const everyone = anyone.reference("*", "*");
    await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: everyone,
        isLink: true,
    });

    // render the share with the wildcard's own title
    const listed = await call(revision, "list", {});
    const share = listed.items.find((each) => each.kind === "grant");
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const texts = page
        .lines(present(share, "the link's revision"), {})
        .map((line) => page.render(line, {}, localization, () => "anyone with the link"));
    expect([share?.share, texts]).toEqual([
        { subject: everyone, before: null, after: roles.editor },
        [`shared with ${isolate("anyone with the link")} as ${isolate("editor")}`],
    ]);
});

test("write a role change as one share revision", async () => {
    const { call } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const bob = principal.user.reference("universe", users.bob);
    const viewer = await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.VIEWER,
        subject: bob,
    });
    await call(relationship, "update", { id: viewer.id, role: Role.EDITOR });

    // record the grant, then the change from viewer to editor
    const listed = await call(revision, "list", {});
    const shares = listed.items
        .filter((each) => each.share !== null)
        .toSorted((left, right) => left.startedAt - right.startedAt);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const texts = shares.map((each) =>
        page.lines(each, {}).map((line) => page.render(line, {}, localization, () => "Bob")),
    );
    expect([shares.map((each) => [each.kind, each.share]), texts]).toEqual([
        [
            ["grant", { subject: bob, before: null, after: roles.viewer }],
            ["grant", { subject: bob, before: roles.viewer, after: roles.editor }],
        ],
        [
            [`shared with ${isolate("Bob")} as ${isolate("viewer")}`],
            [`changed ${isolate("Bob")} from ${isolate("viewer")} to ${isolate("editor")}`],
        ],
    ]);
});

test("record shares by a role of the space", async () => {
    // declare a role of the space on a page for bob, then remove it with its share
    const { call, store, environment, at } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const object = page.reference(spaceId, created.id);
    const bob = principal.user.reference("universe", users.bob);
    const manager = {
        installationId: Identifier.create("installation", environment),
        packageId: page.typeReference.packageId,
        name: "reader",
    };
    const declare = async (permissions: RolePermission[]) =>
        await store.mutate(store.as(role), {
            calls: [
                role.call("declare", {
                    scope: spaceId,
                    name: "Reader",
                    description: "Reads pages",
                    permissions,
                    subjects: [bob],
                    object,
                    manager,
                }),
            ],
            id: RequestId.create(environment),
        });
    await declare([page.permission("read")]);
    await at(MINUTE);
    await declare([]);

    // expect the role's name in both revisions
    const listed = await call(revision, "list", {});
    const shares = listed.items
        .filter((each) => each.share !== null)
        .toSorted((left, right) => left.startedAt - right.startedAt);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const write = (each: (typeof shares)[number]) =>
        page.lines(each, {}).map((line) => page.render(line, {}, localization, () => "Bob"));
    const granted = present(shares[0]?.share?.after, "the shared role");
    const reader = { id: RevisionShare.role(granted).id, name: "Reader" };
    expect(shares.map((each) => [each.kind, each.share, write(each)])).toEqual([
        [
            "grant",
            { subject: bob, before: null, after: reader },
            [`shared with ${isolate("Bob")} as ${isolate("Reader")}`],
        ],
        [
            "revoke",
            { subject: bob, before: reader, after: null },
            [`stopped sharing with ${isolate("Bob")} as ${isolate("Reader")}`],
        ],
    ]);

    // read a share stored with its role's identifier alone
    const stored = present(shares[0], "the first share");
    const earlier = { subject: bob, before: null, after: Role.VIEWER.id };
    expect(write({ ...stored, share: earlier })).toEqual([
        `shared with ${isolate("Bob")} as ${isolate("viewer")}`,
    ]);
});

test("move a claimed share to its person", async () => {
    // share a page with an address twice, and make the second share an editor
    const { call, store, at, environment } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const object = page.reference(spaceId, created.id);
    const address = Contact.subject(Contact.email("bob@example.com"));
    const first = await call(relationship, "create", {
        object,
        role: Role.VIEWER,
        subject: address,
    });
    await at(MINUTE);
    await call(relationship, "delete", { id: first.id });
    await at(2 * MINUTE);
    const second = await call(relationship, "create", {
        object,
        role: Role.VIEWER,
        subject: address,
    });
    await at(3 * MINUTE);
    await call(relationship, "update", { id: second.id, role: Role.EDITOR });

    // claim the second share for bob
    await at(60 * MINUTE);
    const bob = principal.user.reference("universe", users.bob);
    await store.mutate(store.as(relationship), {
        calls: [relationship.call("claim", { scope: spaceId, id: second.id, subject: bob })],
        id: RequestId.create(environment),
    });

    // expect the same revisions, those of the second share with bob
    const listed = await call(revision, "list", {});
    const shares = listed.items
        .filter((each) => each.share !== null)
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map(({ kind, share, caller, changes }) => ({ kind, share, caller: caller.id, changes }));
    const { viewer, editor } = roles;
    const by = { caller: users.alice };
    expect(shares).toEqual([
        {
            ...by,
            kind: "grant",
            share: { subject: address, before: null, after: viewer },
            changes: 1,
        },
        {
            ...by,
            kind: "revoke",
            share: { subject: address, before: viewer, after: null },
            changes: 1,
        },
        { ...by, kind: "grant", share: { subject: bob, before: null, after: viewer }, changes: 2 },
        {
            ...by,
            kind: "grant",
            share: { subject: bob, before: viewer, after: editor },
            changes: 2,
        },
    ]);
});

test("write the caller's own share as joining and leaving", async () => {
    const { call } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    const bob = principal.user.reference("universe", users.bob);
    await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: bob,
    });

    // read the grant as one the caller made for itself, then as its revoke
    const listed = await call(revision, "list", {});
    const grant = present(
        listed.items.find((each) => each.kind === "grant"),
        "the grant",
    );
    const own = {
        ...grant,
        share: { subject: grant.caller, before: null, after: roles.editor },
    };
    const left = { ...grant, kind: "revoke" as const };
    const leaving = {
        ...left,
        share: { subject: grant.caller, before: roles.editor, after: null },
    };
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const texts = [own, leaving].map((each) =>
        page.lines(each, {}).map((line) => page.render(line, {}, localization, () => "")),
    );
    expect(texts).toEqual([[`joined as ${isolate("editor")}`], [`left as ${isolate("editor")}`]]);
});

test("record trash, restore, archive and unarchive as revisions", async () => {
    // trash, restore, archive and unarchive a ticket in separate sessions
    const { call, at } = await servePages();
    const created = await call(ticket, "create", { title: "Plan" });
    for (const [index, verb] of (
        ["delete", "restore", "archive", "unarchive"] as const
    ).entries()) {
        await at((index + 1) * 30 * MINUTE);
        await call(ticket, verb, { id: created.id });
    }

    // record each phase mark before and after, and write it as its verb's event
    const listed = await call(revision, "list", {});
    const sessions = listed.items.toSorted((left, right) => left.startedAt - right.startedAt);
    const marks = sessions
        .slice(1)
        .map((each) =>
            Object.fromEntries(
                Object.entries(each.fields).map(([name, value]) => [
                    name,
                    { before: value.before !== null, after: value.after !== null },
                ]),
            ),
        );
    expect(marks).toEqual([
        { deletedAt: { before: false, after: true } },
        { deletedAt: { before: true, after: false } },
        { archivedAt: { before: false, after: true } },
        { archivedAt: { before: true, after: false } },
    ]);
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const texts = sessions.map((each) =>
        ticket
            .lines(each, {})
            .map((line) => ticket.render(line, {}, localization, (subject) => subject.id)),
    );
    expect(texts).toEqual([
        [`created ${isolate("ticket")}`],
        [`moved ${isolate("ticket")} to trash`],
        [`restored ${isolate("ticket")}`],
        [`archived ${isolate("ticket")}`],
        [`unarchived ${isolate("ticket")}`],
    ]);

    // find the move to the trash alone, without the restore from it
    const deletions = await call(revision, "list", {
        where: { "fields.deletedAt.after": { isNotNull: true } },
    });
    expect(deletions.items.map(({ id }) => id)).toEqual([sessions[1]?.id]);

    // take each back by the opposite verb
    expect(sessions.map((each) => ticket.inverse(each))).toEqual([
        "delete",
        "restore",
        "delete",
        "unarchive",
        "archive",
    ]);
});

test("type a condition on a field's values", () => {
    // allow the value before or after, and refuse another key and the pair of both
    type Name = keyof Condition<Revision>;
    expectTypeOf<"fields.deletedAt.after">().toExtend<Name>();
    expectTypeOf<"fields.deletedAt.before">().toExtend<Name>();
    expectTypeOf<"fields.deletedAt.aftr">().not.toExtend<Name>();
    expectTypeOf<"fields.deletedAt">().not.toExtend<Name>();
});

test("retain the history of a removed object", async () => {
    // change a badge and a draft, then remove both
    const { call, at, store, environment } = await servePages();
    const { id } = await call(badge, "create", { title: "Gate" });
    const draft = await call(badge, "create", { title: "draft" });
    await at(30 * MINUTE);
    await call(badge, "update", { id, title: "Door" });
    await call(badge, "update", { id: draft.id, uses: 2 });
    await at(60 * MINUTE);
    await call(badge, "delete", { id });
    await call(badge, "delete", { id: draft.id });

    // read its revisions as the space, its only manager
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const context = subjectContext(spacePrincipal(spaceId), spaceId, { environment });
    const listed = await request(store, revision, "list", spaceId, {}, context);
    const sessions = listed.items.toSorted((left, right) => left.startedAt - right.startedAt);
    const removedAt = 60 * MINUTE;
    expect(
        sessions.map((each) => ({
            parent: each.parent.id,
            fields: each.fields,
            removedAt: each.removedAt,
            lines: badge
                .lines(each, {})
                .map((line) => badge.render(line, {}, localization, (subject) => subject.id)),
        })),
    ).toEqual([
        {
            parent: id,
            fields: { title: { before: null, after: "Gate" } },
            removedAt,
            lines: [`created ${isolate("badge")}`],
        },
        {
            parent: id,
            fields: { title: { before: "Gate", after: "Door" } },
            removedAt,
            lines: [`changed ${isolate("title")} from ${isolate("Gate")} to ${isolate("Door")}`],
        },
        {
            parent: id,
            fields: {
                title: { before: "Door", after: null },
                deletedAt: { before: null, after: removedAt },
            },
            removedAt,
            lines: [`deleted ${isolate("badge")}`],
        },
    ]);

    // read none as the person whose badge it was
    expect((await call(revision, "list", {})).items).toEqual([]);
});

test("drop a session whose changes undo each other", async () => {
    // retitle a ticket and retitle it back in one session
    const { call } = await servePages();
    const created = await call(ticket, "create", { title: "Plan" });
    await call(ticket, "update", { id: created.id, title: "Trip" });
    await call(ticket, "update", { id: created.id, title: "Plan" });

    // trash, restore, archive and unarchive it in one session
    for (const verb of ["delete", "restore", "archive", "unarchive"] as const) {
        await call(ticket, verb, { id: created.id });
    }

    // keep only its creation
    const listed = await call(revision, "list", {});
    expect(listed.items.map((each) => each.kind)).toEqual(["create"]);
});

test("record a nested update in one session", async () => {
    // retitle a ticket, then retitle it through a method in the same minute
    const { call } = await servePages();
    const { id } = await call(ticket, "create", { title: "Plan" });
    await call(ticket, "update", { id, title: "Trip" });
    await call(ticket, "retitle", { id, title: "Route" });

    // expect one revision of both edits
    const { items } = await call(revision, "list", {});
    const edits = items.filter(({ kind }) => kind === "update");
    expect(edits.map(({ fields }) => fields)).toEqual([
        { title: { before: "Plan", after: "Route" } },
    ]);
});

test("start a revision after a restore", async () => {
    // retitle a ticket, write its former title as a restore does, then retitle it again
    const { call, storage } = await servePages();
    const { id } = await call(ticket, "create", { title: "Plan" });
    await call(ticket, "update", { id, title: "Trip" });
    const { table } = ticket;
    await storage.database.transaction(async (transaction) => {
        await transaction.update(table).set({ title: "Plan" }).where(eq(table.id, id));
    });
    await call(ticket, "update", { id, title: "Route" });

    // expect a revision of each edit, by the title it wrote
    const { items } = await call(revision, "list", {});
    const edits = items.filter(({ kind }) => kind === "update");
    const titles = edits.map(({ fields }) => [fields["title"]?.after, fields["title"]?.before]);
    expect(titles.length).toBe(2);
    expect(Object.fromEntries(titles)).toEqual({ Trip: "Plan", Route: "Plan" });
});

test("record an edit and a move to the trash apart", async () => {
    // retitle a ticket, then trash it in the same minute
    const { call } = await servePages();
    const created = await call(ticket, "create", { title: "Plan" });
    await call(ticket, "update", { id: created.id, title: "Trip" });
    await call(ticket, "delete", { id: created.id });

    // list the fields of each revision
    const { items } = await call(revision, "list", { orderBy: { endedAt: "asc", id: "asc" } });
    expect(items.map((each) => [each.kind, Object.keys(each.fields)])).toEqual([
        ["create", ["owner", "title"]],
        ["update", ["title"]],
        ["update", ["deletedAt"]],
    ]);
});

test("skip excepted fields", async () => {
    // change the views and the title
    const { call, at } = await servePages();
    const { id } = await call(ticket, "create", { title: "Plan", views: 1 });
    await at(30 * MINUTE);
    await call(ticket, "update", { id, views: 2 });
    await at(60 * MINUTE);
    await call(ticket, "update", { id, title: "Trip", views: 3 });
    await at(90 * MINUTE);
    await call(ticket, "update", { id, views: 4 });

    // revert the title
    const listed = await call(revision, "list", {});
    const sessions = listed.items.toSorted((left, right) => left.startedAt - right.startedAt);
    await call(ticket, "revert", { id, at: present(sessions[1], "the retitling").from });
    const { title, views } = await call(ticket, "get", { id });

    // expect revisions of the title and the last views
    expect({
        sessions: sessions.map(({ kind, fields }) => [kind, fields["title"], fields["views"]]),
        reverted: { title, views },
    }).toEqual({
        sessions: [
            ["create", { before: null, after: "Plan" }, undefined],
            ["update", { before: "Plan", after: "Trip" }, undefined],
        ],
        reverted: { title: "Plan", views: 4 },
    });
});

test("refuse an unknown excepted field", () => {
    const poll = defineObject({
        name: "poll",
        plural: "polls",
        title: t`${plural(argument("count"), { one: "poll", other: "polls" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller().hidden() },
        access: { permissions: { read: relation("owner") } },
        traits: [tracked({ by: "read", except: ["votes"] })],
    });
    expect(() => poll.requireValid()).toThrow(
        new TypeError("history of 'poll' is invalid: 'votes' in except is not a field"),
    );
});

test("open a device after a session undid its changes", async () => {
    // serve tracked memos and their revisions
    const world = testSimulation().environment("test");
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: space,
            fields: {
                owner: field.reference(principal.user).caller().hidden(),
                title: field.string().labeled(t.context("label")`title`),
            },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
            traits: [tracked({ by: "write" })],
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const memos = definePackage({ ...testIdentity, objects: [memo] });
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { memo }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: serversOf([revision, memo]),
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(memos) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // retitle a memo and back in one mutation
    const alice = served.as(users.alice).client(memos);
    const created = await alice.memo.create({ spaceId, title: "Plan" });
    const retitle = (title: string) => {
        const built = memo.callFrom("update", { spaceId, id: created.id, title }, spaceId, world);

        return built.kind === "mutation" ? built.mutation.calls : [];
    };
    const mutation = {
        id: RequestId.create(world),
        calls: [...retitle("Trip"), ...retitle("Plan")],
    };
    await ObjectRemote.mutate(served.as(users.alice).connect(memos), spaceId, mutation);

    // open a device following the memo's revisions
    const objects = { memo, revision };
    const local = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(local.database, spaceId, objects);
    const device = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(memos),
    });
    const parent = { packageId: memo.package.id, type: memo.name, id: created.id };
    const followed = device.revision.findMany({ where: { parent } }).subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await followed.close();
        await tasks.close();
        await device.$close();
        await local.close();
    });

    // expect only the creation
    const stored = async () =>
        (
            await device.$database
                .select({ kind: revision.table.kind })
                .from(revision.table)
                .orderBy(asc(revision.table.startedAt))
        ).map((row) => row.kind);
    await expect.poll(stored).toEqual(["create"]);
});

test("read an earlier edition's revision in the type's edition", () => {
    // rename the page's title to name and its body to text, and drop its summary
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        convert: { 2: { name: Expression.column("title"), content: Expression.column("body") } },
        fields: {
            name: field.string().labeled(t.context("label")`name`),
            content: field.text(),
        },
        access: { permissions: { read: through("scope", "read") } },
    });

    // read the first edition's fields and edited texts under their new names
    const upgraded = note.upgradeRevision({
        edition: 1,
        fields: {
            title: { before: "Plan", after: "Roadmap" },
            summary: { before: "short", after: "long" },
        },
        texts: ["body"],
    });
    expect({ edition: note.edition, ...upgraded }).toEqual({
        edition: 2,
        fields: { name: { before: "Plan", after: "Roadmap" } },
        texts: ["content"],
    });

    // refuse a revision of a later edition than the type's
    expect(() => note.upgradeRevision({ edition: 3, fields: {}, texts: [] })).toThrow(
        "edition '3' is invalid: a revision has it, but 'note' is at edition '2'",
    );

    // expect an edit alone
    const later = {
        kind: "update" as const,
        caller: principal.user.reference("universe", users.alice),
        edition: 3,
        fields: { label: { before: "Plan", after: "Roadmap" } },
        texts: [],
        share: null,
    };
    expect(note.lines(later, {})).toEqual([note.event("update")]);
});

test("phrase a field's changes in its own words", () => {
    // declare a duplicate reference with its own lines, beside a plain title
    const issue = defineObject({
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            duplicateOf: field
                .reference(page)
                .optional()
                .labeled(t.context("label")`duplicate of`)
                .labeledRevisions({
                    set: t`marked as duplicate of ${argument("after")}`,
                    cleared: t`unmarked as duplicate`,
                }),
        },
        access: { permissions: { read: through("scope", "read") } },
    });
    const caller = principal.user.reference("universe", users.alice);
    const linesOf = (fields: Record<string, { before: string | null; after: string | null }>) =>
        issue.lines({ kind: "update", caller, edition: 1, fields, texts: [], share: null }, {});

    // render each line with its raw values, as a view puts each object in its place
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    const texts = [
        linesOf({ duplicateOf: { before: null, after: "page-launch" } }),
        linesOf({ duplicateOf: { before: "page-launch", after: "page-press" } }),
        linesOf({ duplicateOf: { before: "page-launch", after: null } }),
        linesOf({ title: { before: null, after: "Plan" } }),
    ].map((lines) =>
        lines.map((line) =>
            localization.render(
                "before" in line
                    ? {
                          ...line.message,
                          values: {
                              ...line.message.values,
                              before: line.before,
                              after: line.after,
                          },
                      }
                    : line.message,
            ),
        ),
    );
    expect(texts).toEqual([
        [`marked as duplicate of ${isolate("page-launch")}`],
        [
            `changed ${isolate("duplicate of")} from ${isolate("page-launch")} to ${isolate("page-press")}`,
        ],
        ["unmarked as duplicate"],
        [`set ${isolate("title")} to ${isolate("Plan")}`],
    ]);
});

test("refuse untracked history", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // read pages through an untracked folder
    const folder = defineObject({
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller().hidden() },
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
        },
    });
    const sheet = defineObject({
        name: "sheet",
        plural: "sheets",
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: {
            permissions: { read: through("parent", "read") },
        },
        traits: [nested({ in: folder, add: "read" }), tracked({ by: "read" })],
    });

    // refuse the sheet's history, which the folder's lost changes decided
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const events = await testEvents(storage.database, world);
    const servers = serversOf([revision, folder, sheet]);
    expect(
        () =>
            new ObjectStore({
                chain: async () => undefined,
                environment: world,
                principal: spacePrincipal(spaceId),
                servers,
                callKey: testCallKey,
                events,
                origin: { package: revision.package },
            }),
    ).toThrow(
        new TypeError(
            "object 'sheet' records history but reads through 'folder', which has no history: add tracked() to the traits of 'folder'",
        ),
    );

    // serve the same package as an installation
    const installation = await testServerContext(revision.package, spaceId, world);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: servers.map(({ implementation }) => ({
            kind: "installation" as const,
            implementation,
            server: installation,
        })),
        blobs: testBlobs(storage.database, world),
        origin: { package: revision.package },
    });

    // leave the installation out, serving none of its types, with why
    expect({
        served: [revision, folder, sheet].map((type) =>
            store.objects.some((each) => each.same(type)),
        ),
        refused: store.refused,
    }).toEqual({
        served: [false, false, false],
        refused: [
            {
                installation: installation.installation,
                packageId: revision.package.id,
                error: new TypeError(
                    "object 'sheet' records history but reads through 'folder', which has no history: add tracked() to the traits of 'folder'",
                ),
            },
        ],
    });
});

test("refuse unserved revision types", async () => {
    // record a memo's history in the revision type
    const world = testSimulation().environment("test");
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller().hidden() },
        access: {
            permissions: { read: relation("owner") },
            reserved: ["read"],
        },
        traits: [tracked({ by: "read" })],
    });

    // serve the memos as an installation beside nothing serving the revision type
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const installation = await testServerContext(memo.package, spaceId, world);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([memo]).map(({ implementation }) => ({
            kind: "installation" as const,
            implementation,
            server: installation,
        })),
        blobs: testBlobs(storage.database, world),
        origin: { package: memo.package },
    });

    // leave the installation out with why
    expect({
        isServed: store.objects.some((each) => each.same(memo)),
        refused: store.refused,
    }).toEqual({
        isServed: false,
        refused: [
            {
                installation: installation.installation,
                packageId: memo.package.id,
                error: new TypeError(
                    "object 'memo' records history in 'revision', which nothing here serves",
                ),
            },
        ],
    });
});

test("serve relationship-decided history", async () => {
    // read pages through an untracked shelf whose readers are relationships, never its row
    const world = testSimulation().environment("test");
    const shelf = defineObject({
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: {
            relations: { reader: { subjects: [principal.user] } },
            permissions: { read: relation("reader") },
        },
    });
    const sheet = defineObject({
        name: "sheet",
        plural: "sheets",
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: {
            permissions: { read: through("parent", "read") },
        },
        traits: [nested({ in: shelf, add: "read" }), tracked({ by: "read" })],
    });

    // serve the sheet's history, as the shelf's relationships keep theirs
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({ packages: [objectPackage], follows: [], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([revision, shelf, sheet]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: revision.package },
    });
    expect(store.objects.some((type) => type.same(sheet))).toBe(true);
});

/** Serve pages over a new database to one user at a set time. */
async function servePages(added: readonly ObjectType[] = []) {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");

    // store the pages, their revisions and checkpoints, and requests in one database
    const objects = [
        revision,
        checkpointHandler.object,
        page,
        proposal,
        binder,
        paper,
        document,
        board,
        card,
        goal,
        sticker,
        ticket,
        badge,
        textChunk,
        relationship,
        role,
        rolePermission,
    ];
    const databaseOf = (further: readonly ObjectType[]) =>
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [
                    objectPackage,
                    {
                        objects: Object.fromEntries(
                            [...objects, ...further].map((object) => [object.name, object]),
                        ),
                        tables: [],
                    },
                ],
                follows: [],
                tables: [],
            }),
        });
    const storage = await TestDatabase.create(databaseOf(added), {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // decide every call as the current user at the current time
    let current = users.alice;
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([...objects, ...added]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: revision.package,
        },
        environment: world,
    });
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const sign = () =>
        userContext(current, spaceId, {
            signal: controller.signal,
            environment: world,
        });
    let context = sign();

    return {
        environment: world,
        storage,
        store,
        tables: (further: readonly ObjectType[]) => databaseOf(further).tables,
        call: <Object extends ObjectType, Name extends CallableName<Object>>(
            object: Object,
            name: Name,
            input: NoInfer<RequestInput<Object, Name>>,
        ) => request(store, object, name, spaceId, input, context),
        as: (caller: Identifier<"user">) => {
            current = caller;
            context = sign();
        },
        at: async (time: number) => {
            await simulation.jump(time);
            context = sign();
        },
    };
}

test("relate a board's history", () => {
    // relate a reference by its inverse and a parent by the type
    const graph = new RelationGraph([board, card, goal]);
    expect(graph.history(board).map(({ type, name, column }) => [type.name, name, column])).toEqual(
        [
            ["card", "cards", "boardId"],
            ["goal", "goals", "parentId"],
        ],
    );

    // relate none without the related types or the owner
    expect([
        new RelationGraph([board]).history(board),
        new RelationGraph([card]).owners(card),
    ]).toEqual([[], []]);
});

/** Define a release of parcels, whose weight is a text and later a number. */
function parcelOf(version: string, isLater: boolean) {
    return defineObject(
        {
            name: "parcel",
            plural: "parcels",
            title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
            scope: space,
            ...(isLater ? { convert: { 2: { weight: Expression.literal(1) } } } : {}),
            fields: {
                title: field.string(),
                weight: isLater ? field.integer() : field.string(),
            },
            traits: [shareable({ isPublic: true }), tracked({ by: "write" })],
        },
        (method) => ({ create: method.create(), update: method.update() }),
        { package: PackageVersion.parse({ ...LANES, version }) },
    );
}

test("refuse versions from before a conversion", async () => {
    // declare both releases
    const former = parcelOf("2026.9.0", false);
    const later = parcelOf("2026.9.1", true);

    // change a parcel's title, then release the numbers
    const { call, at, storage, store, tables } = await servePages([former]);
    const { id } = await call(former, "create", { title: "Seeds", weight: "5" });
    await at(30 * MINUTE);
    await call(former, "update", { id, title: "Bulbs" });
    const { items } = await call(revision, "list", {});
    const [, titled] = items.toSorted((left, right) => left.startedAt - right.startedAt);
    await storage.database.migrate(tables([later]), { scope: TEST_SCOPE });
    const objects = [...store.objects.filter((each) => !each.same(former)), later];
    store.apply(serversOf(objects), store.handlerClients);

    // undo the title's change alone, then read, list and revert to before it
    await at(90 * MINUTE);
    await call(later, "revert", { id, of: present(titled, "the retitling").id });
    const { title, weight } = await call(later, "get", { id });
    const earlier = present(titled, "the retitling").from;
    expect({
        title,
        weight,
        refused: [
            await refusal(call(later, "get", { id, at: earlier })),
            await refusal(call(later, "list", { at: earlier })),
            await refusal(call(later, "revert", { id, at: earlier })),
        ],
    }).toEqual({
        title: "Seeds",
        weight: 1,
        refused: Array.from({ length: 3 }, () => [
            "NOT_FOUND",
            "CHANGES_NOT_FOUND",
            `changes after '${earlier.sequence}' not found: they were compacted, so list the tables again`,
        ]),
    });
});

test("refuse relations to objects without history", async () => {
    // refer into the history of a card, which has none of its own
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: space,
            fields: { card: field.reference(card, { history: true }).local() },
            access: { permissions: { read: through("card", "read") } },
        },
        (method) => ({ get: method.get() }),
    );
    expect(
        await refusal(() => definePackage({ ...testIdentity, objects: [board, card, note] })),
    ).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "reference 'card' of object 'note' is invalid: its target has no history",
    ]);
});

test("record and revert a board's cards as its history", async () => {
    const { call, at } = await servePages();

    // draw two cards, one with a note, then later change it, remove the other and add a third
    const created = await call(board, "create", { title: "Launch" });
    const parent = { id: created.id };
    const first = await call(card, "create", { board: parent, label: "Plan" });
    const write = (edits: readonly TextEdit[]) =>
        call(card, "edit", { id: first.id, field: "note", edits });
    await write([{ insert: "Ship it", run: "ada", start: 0 }]);
    const noted = (await call(card, "get", { id: first.id })).note;
    const second = await call(card, "create", { board: parent, label: "Build" });
    await at(30 * MINUTE);
    await call(card, "update", { id: first.id, label: "Roadmap" });
    await write([{ insert: "Later: ", run: "bea", start: 0 }]);
    await call(card, "delete", { id: second.id });
    await call(card, "create", { board: parent, label: "Ship" });

    // list the board's sessions, each with the relations it changed
    const sessions = async () =>
        (await call(revision, "list", { where: { parent: { id: created.id } } })).items
            .toSorted((left, right) => left.startedAt - right.startedAt)
            .map((session) => [session.kind, session.relations]);
    const labels = async () =>
        (await call(card, "list", {})).items.map((each) => each.label).toSorted();
    expect([await sessions(), await labels()]).toEqual([
        [
            ["create", []],
            ["update", ["cards"]],
            ["update", ["cards"]],
        ],
        ["Roadmap", "Ship"],
    ]);

    // revert the board to before the later session, putting back its cards as they stood
    const listed = await call(revision, "list", { where: { parent: { id: created.id } } });
    const later = present(
        listed.items.toSorted((left, right) => right.startedAt - left.startedAt)[0],
        "the later session",
    );
    const reverted = await call(board, "revert", { id: created.id, at: later.from });
    const note = (await call(card, "get", { id: first.id })).note;
    expect([reverted.relations, await labels(), note, (await sessions()).at(-1)]).toEqual([
        ["cards"],
        ["Build", "Plan"],
        noted,
        ["revert", ["cards"]],
    ]);
});

test("undo and redo a restored version with its cards", async () => {
    // draw a card with a note, then change the board, the card and its note later
    const { environment, store, call, at } = await servePages();
    const { id } = await call(board, "create", { title: "Launch" });
    const first = await call(card, "create", { board: { id }, label: "Plan" });
    const write = (insert: string, run: string) =>
        call(card, "edit", { id: first.id, field: "note", edits: [{ insert, run, start: 0 }] });
    await write("Ship it", "ada");
    await at(30 * MINUTE);
    await call(board, "update", { id, title: "Roadmap" });
    await call(card, "update", { id: first.id, label: "Later" });
    await write("Not yet: ", "bea");
    await call(card, "create", { board: { id }, label: "Added" });
    const read = async () => {
        const { items } = await call(card, "list", { orderBy: { label: "asc" } });

        return {
            title: (await call(board, "get", { id })).title,
            cards: items.map(({ label, note }) => [label, note]),
        };
    };
    const changed = await read();

    // restore the version before, whose restore is undone, redone and undone again
    const { items } = await call(revision, "list", { where: { parent: { id } } });
    const { from } = present(
        items.find((item) => item.startedAt === 30 * MINUTE),
        "the later session",
    );
    await at(60 * MINUTE);
    let latest = RequestId.create(environment);
    await call(board, "revert", { requestId: latest, id, at: from });
    const states = [await read()];

    // change a restored card and undo that
    const undo = async (undone: Call) => {
        const undoing = RequestId.create(environment);
        await store.mutate(userContext(users.alice, spaceId, { environment }).access(), {
            id: undoing,
            calls: [undone],
        });

        return undoing;
    };
    const moving = RequestId.create(environment);
    await call(card, "update", { requestId: moving, id: first.id, label: "Moved" });
    await undo(card.record("undo", { id: first.id, request: moving }, spaceId));
    for (const time of [61, 62, 63]) {
        await at(time * MINUTE);
        latest = await undo(board.record("undo", { id, request: latest }, spaceId));
        states.push(await read());
    }

    // expect each version whole, and one restored version in the history
    const kinds = (await call(revision, "list", { where: { parent: { id } } })).items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind === "revert")).toEqual(["revert"]);
    const [restored] = states;
    expect(restored?.title).toBe("Launch");
    expect(restored?.cards.map(([label]) => label)).toEqual(["Plan"]);
    expect(states).toEqual([restored, changed, restored, changed]);
});

test("revert without cards of deleted objects", async () => {
    // put stickers on two tickets, change them and delete one of the tickets for good
    const { storage, call, at } = await servePages();
    const created = await call(board, "create", { title: "Launch" });
    const parent = { id: created.id };
    const stored = { id: (await call(ticket, "create", { title: "Stored" })).id };
    const deleted = { id: (await call(ticket, "create", { title: "Deleted" })).id };
    type On = typeof stored;
    const stick = (label: string, tickets: { ticket: On; beside?: On; origin: On }) =>
        call(sticker, "create", { board: parent, label, ...tickets });
    await stick("On deleted", { ticket: deleted, origin: stored });
    await stick("Beside", { ticket: stored, beside: deleted, origin: stored });
    const standing = await stick("From deleted", { ticket: stored, origin: deleted });
    await at(30 * MINUTE);
    const { items } = await call(sticker, "list", {});
    for (const { id } of items.filter((item) => item.id !== standing.id)) {
        await call(sticker, "delete", { id });
    }
    await call(sticker, "update", { id: standing.id, label: "Renamed" });
    await storage.database.transaction(async (transaction) => {
        await transaction.delete(ticket.table).where(eq(ticket.table.id, deleted.id));
    });

    // revert the board to before, without the sticker on the deleted ticket
    const listed = await call(revision, "list", { where: { parent: { id: created.id } } });
    const later = present(
        listed.items.find((item) => item.startedAt === 30 * MINUTE),
        "the later session",
    );
    const reverted = await call(board, "revert", { id: created.id, at: later.from });
    const stickers = (await call(sticker, "list", { orderBy: { label: "asc" } })).items;
    expect({
        reverted,
        stickers: stickers.map(({ label, ticket: on, beside }) => [label, on.id, beside]),
    }).toEqual({
        reverted: { inverse: {}, relations: ["stickers"], left: ["stickers"] },
        stickers: [
            ["Beside", stored.id, null],
            ["From deleted", stored.id, null],
        ],
    });
});

test("revert without cards moved away", async () => {
    // put two stickers on a board, then move one to another board and rename the other
    const { board: own, other, ...stickers } = await serveStickers();
    const [moved, renamed] = [await stickers.stick("Moved"), await stickers.stick("Named")];
    const before = await stickers.start(own);
    await stickers.change(moved, { board: other });
    await stickers.change(renamed, { label: "Renamed" });

    // revert the board, leaving the moved sticker where it is
    const reverted = await stickers.revert(own, before);
    expect({ reverted, stickers: await stickers.list() }).toEqual({
        reverted: { inverse: {}, relations: ["stickers"], left: ["stickers"] },
        stickers: [
            ["Moved", other.id],
            ["Named", own.id],
        ],
    });
});

test("revert cards with swapped keys", async () => {
    // swap the labels of two stickers through a third one
    const { board: own, ...stickers } = await serveStickers();
    const [first, second] = [await stickers.stick("First"), await stickers.stick("Second")];
    const before = await stickers.start(own);
    const original = (await stickers.call(sticker, "list", { orderBy: { id: "asc" } })).items;
    await stickers.change(first, { label: "Free" });
    await stickers.change(second, { label: "First" });
    await stickers.change(first, { label: "Second" });

    // revert the board, which gives each its own label back
    const reverted = await stickers.revert(own, before);
    const after = (await stickers.call(sticker, "list", { orderBy: { id: "asc" } })).items;
    expect({ reverted, labels: after.map(({ id, label }) => [id, label]) }).toEqual({
        reverted: { inverse: {}, relations: ["stickers"], left: [] },
        labels: original.map(({ id, label }) => [id, label]),
    });
});

test("revert without cards of used keys", async () => {
    // delete two stickers of a board, then use the label of one on another board
    const { board: own, other, ...stickers } = await serveStickers();
    const deleted = [await stickers.stick("Used"), await stickers.stick("Free")];
    const before = await stickers.start(own);
    for (const id of deleted) {
        await stickers.call(sticker, "delete", { id });
    }
    await stickers.stick("Used", other);

    // revert the board, leaving the label to the other board
    const reverted = await stickers.revert(own, before);
    expect({ reverted, stickers: await stickers.list() }).toEqual({
        reverted: { inverse: {}, relations: ["stickers"], left: ["stickers"] },
        stickers: [
            ["Free", own.id],
            ["Used", other.id],
        ],
    });
});

test("revert with cards moved in", async () => {
    // start a session, then move an earlier and a new sticker of another board to the board
    const { board: own, other, ...stickers } = await serveStickers();
    const earlier = await stickers.stick("Earlier", other);
    const before = await stickers.start(own);
    const later = await stickers.stick("Later", other);
    await stickers.stick("Added");
    await stickers.change(earlier, { board: own });
    await stickers.change(later, { board: own });

    // revert the board, removing only the sticker created on it
    const reverted = await stickers.revert(own, before);
    expect({ reverted, stickers: await stickers.list() }).toEqual({
        reverted: { inverse: {}, relations: ["stickers"], left: ["stickers"] },
        stickers: [
            ["Earlier", own.id],
            ["Later", own.id],
        ],
    });
});

test("record a moved content on both boards", async () => {
    // move a sticker from one board to another in a session of its own
    const { board: own, other, call, ...stickers } = await serveStickers();
    const id = await stickers.stick("Moved");
    await stickers.at(30 * MINUTE);
    await stickers.change(id, { board: other });

    // list the session on the board it left and the one it is on
    const { items } = await call(revision, "list", { where: { startedAt: 30 * MINUTE } });
    const recorded = items.map(({ parent, kind, relations }) => [parent.id, kind, relations]);
    expect(new Set(recorded)).toEqual(
        new Set([
            [own.id, "update", ["stickers"]],
            [other.id, "update", ["stickers"]],
        ]),
    );
});

/** Serve two boards, with verbs over the stickers on them. */
async function serveStickers() {
    // create the boards and the ticket every sticker is on
    const { call, at } = await servePages();
    const own = { id: (await call(board, "create", { title: "Own" })).id };
    const other = { id: (await call(board, "create", { title: "Other" })).id };
    const on = { id: (await call(ticket, "create", { title: "Ticket" })).id };

    return {
        call,
        at,
        board: own,
        other,
        /** Put a sticker on a board. */
        stick: async (label: string, target = own) => {
            const input = { board: target, label, ticket: on, origin: on };

            return (await call(sticker, "create", input)).id;
        },
        /** Change a sticker. */
        change: (
            id: Identifier<"sticker">,
            changes: { readonly board?: typeof own; readonly label?: string },
        ) => call(sticker, "update", { id, ...changes }),
        /** Start a session of a board and read the position before it. */
        start: async (target: typeof own) => {
            await at(30 * MINUTE);
            await call(board, "update", { id: target.id, title: "Later" });
            const { items } = await call(revision, "list", { where: { parent: target } });

            return present(
                items.find((item) => item.startedAt === 30 * MINUTE),
                "the later session",
            ).from;
        },
        /** Revert a board to a position. */
        revert: (target: typeof own, position: LogPosition) =>
            call(board, "revert", { id: target.id, at: position }),
        /** List each sticker's label and board. */
        list: async () => {
            const { items } = await call(sticker, "list", { orderBy: { label: "asc" } });

            return items.map(({ label, board: parent }) => [label, parent.id]);
        },
    };
}

test("count a change of a board's cards as an edit of the board, once a minute", async () => {
    // create a board, then change its cards within the minute, after it and shortly after that
    const { call, at } = await servePages();
    const created = await call(board, "create", { title: "Launch" });
    const parent = { id: created.id };
    const edited = async () => {
        const { revision: count, updatedAt } = await call(board, "get", { id: created.id });

        return [count, updatedAt - created.updatedAt];
    };
    const first = await call(card, "create", { board: parent, label: "Plan" });
    const within = await edited();
    await at(5 * MINUTE);
    await call(card, "update", { id: first.id, label: "Roadmap" });
    const after = await edited();
    await call(card, "delete", { id: first.id });

    expect({ within, after, again: await edited() }).toEqual({
        within: [1, 0],
        after: [2, 5 * MINUTE],
        again: [2, 5 * MINUTE],
    });
});

test("record a copy in its own history, none in its source's", async () => {
    // create a board, then copy it in a later session
    const { call, at } = await servePages();
    const created = await call(board, "create", { title: "Plan" });
    await at(30 * MINUTE);
    const copied = await call(board, "copy", { id: created.id });

    // record the source's creation alone, and the copy's own creation
    const revisions = await call(revision, "list", {});
    const kinds = (id: string) =>
        revisions.items.filter((each) => each.parent.id === id).map((each) => each.kind);
    expect({ source: kinds(created.id), copy: kinds(copied.id) }).toEqual({
        source: ["create"],
        copy: ["create"],
    });
});

test("record a body edit as a change of its document", async () => {
    // create a document, then edit its body in a later session
    const { call, at } = await servePages();
    const created = await call(document, "create", { title: "Plan" });
    await at(30 * MINUTE);
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: [{ insert: "Ship it", run: "ada", start: 0 }],
    });

    // advance the document's revision and time, and record the body in the edit's revision
    const edited = await call(document, "get", { id: created.id });
    const revisions = await call(revision, "list", {});
    expect({
        revision: edited.revision,
        updatedAt: edited.updatedAt,
        sessions: revisions.items
            .toSorted((left, right) => left.startedAt - right.startedAt)
            .map(({ fields, texts, changes }) => ({ fields: Object.keys(fields), texts, changes })),
    }).toEqual({
        revision: 2,
        updatedAt: 30 * MINUTE,
        sessions: [
            { fields: ["owner", "title"], texts: [], changes: 1 },
            { fields: [], texts: ["body"], changes: 1 },
        ],
    });
});

test("read, revert and undo a document's title and body", async () => {
    // write a title and a body, then change both in a later session
    const { call, at } = await servePages();
    const created = await call(document, "create", { title: "Plan" });
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: [{ insert: "Ship it", run: "ada", start: 0 }],
    });
    const first = await call(document, "get", { id: created.id });
    await at(30 * MINUTE);
    await call(document, "update", { id: created.id, title: "Roadmap" });
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: [
            { delete: [{ run: "ada", start: 0, text: 4 }] },
            { insert: "Launch", run: "bea", start: 0 },
        ],
    });

    // read both as of the later session's start
    const sessions = (await call(revision, "list", {})).items.toSorted(
        (left, right) => left.startedAt - right.startedAt,
    );
    const later = present(sessions.at(-1), "the later session");
    const version = await call(document, "get", { id: created.id, at: later.from });
    expect({ title: version.title, body: version.body }).toEqual({
        title: first.title,
        body: first.body,
    });

    // revert to it, restoring both
    const edited = await call(document, "get", { id: created.id });
    const reversion = await call(document, "revert", { id: created.id, at: later.from });
    const reverted = await call(document, "get", { id: created.id });
    expect({ title: reverted.title, body: reverted.body }).toEqual({
        title: first.title,
        body: first.body,
    });

    // undo the body's revert through its inverse edits
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: present(reversion.inverse["body"], "the body's inverse edits"),
    });
    const undone = await call(document, "get", { id: created.id });
    expect(undone.body).toEqual(edited.body);
});

test("record the request of a session's first call", async () => {
    // create a page, then change it twice in one session and share it
    const { at, store, ...pages } = await servePages();
    const created = await pages.call(page, "create", { title: "Plan", body: "draft" });
    await at(30 * MINUTE);
    await pages.call(page, "update", { id: created.id, title: "Roadmap" });
    await pages.call(page, "update", { id: created.id, title: "Launch" });
    await pages.call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });

    // find the audit call of each revision's request
    const { items } = await pages.call(revision, "list", {});
    const recorded = await store.events.query(
        audit.call.eventKind(),
        { scopes: [spaceId] },
        { limit: 100 },
    );
    const calls = recorded.events.map(({ data }) => audit.CallEvent.parse(data));
    const methods = items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map(({ kind, requestId }) => [
            kind,
            calls
                .filter(({ execution }) => execution.requestId === requestId)
                .map(({ method }) => method),
        ]);
    expect(methods).toEqual([
        ["create", ["page.create"]],
        ["update", ["page.update"]],
        ["grant", ["relationship.create"]],
    ]);
});

test("leave out installations and restores", async () => {
    // create a page as a person, as an installation and by a restore
    const { call, storage } = await servePages();
    for (const title of ["Plan", "Import", "Copy"]) {
        await call(page, "create", { title, body: "" });
    }
    const { items } = await call(revision, "list", {});
    const idOf = (title: string) =>
        present(
            items.find(({ fields }) => fields["title"]?.after === title),
            `the revision of '${title}'`,
        ).id;
    const { table } = revision;
    await storage.database.transaction(async (transaction) => {
        await transaction
            .update(table)
            .set({ callerType: principal.installation.name })
            .where(eq(table.id, idOf("Import")));
        await transaction
            .update(table)
            .set({ kind: "restore" })
            .where(eq(table.id, idOf("Copy")));
    });

    const timeline = await call(revision, "list", { where: REVISION_TIMELINE });
    expect(timeline.items.map(({ id }) => id)).toEqual([idOf("Plan")]);
});

test("revert one revision of a page", async () => {
    // change both fields as alice, then the title again as bob
    const { call, as, at } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    await at(30 * MINUTE);
    await call(page, "update", { id: created.id, title: "Roadmap", body: "outline" });
    as(users.bob);
    await at(60 * MINUTE);
    await call(page, "update", { id: created.id, title: "Launch" });
    const newest = async () => {
        const { items } = await call(revision, "list", {});

        return items.toSorted((left, right) => right.startedAt - left.startedAt);
    };
    const [, edited] = await newest();
    const { id } = present(edited, "alice's edit");

    // undo alice's edit as bob, leaving the title he changed since
    await at(90 * MINUTE);
    const undone = await call(page, "revert", { id: created.id, of: id });
    const { title, body } = await call(page, "get", { id: created.id });
    expect({ undone, title, body }).toEqual({
        undone: { inverse: {}, relations: [], left: ["title"] },
        title: "Launch",
        body: "draft",
    });

    // record the undo as bob's change, and undo it as any other
    const [latest] = await newest();
    const { id: undo, caller, kind, fields } = present(latest, "the undo's revision");
    await at(120 * MINUTE);
    await call(page, "revert", { id: created.id, of: undo });
    const again = await call(page, "get", { id: created.id });
    expect({ caller, kind, fields, body: again.body }).toEqual({
        caller: principal.user.reference("universe", users.bob),
        kind: "update",
        fields: { body: { before: "outline", after: "draft" } },
        body: "outline",
    });

    // refuse a creation, and a revision of another page
    const creation = present((await newest()).at(-1), "the creation");
    const other = await call(page, "create", { title: "Trip", body: "" });
    expect([
        await refusal(call(page, "revert", { id: created.id, of: creation.id })),
        await refusal(call(page, "revert", { id: other.id, of: id })),
    ]).toEqual([
        [
            "CONFLICT",
            "REQUEST_CONFLICT",
            `cannot revert revision '${creation.id}': it left nothing to take back`,
        ],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `revision '${id}' not found`],
    ]);
});

test("revert a change and its revert at once", async () => {
    // change the title long after the creation
    const { call, at } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    await at(30 * MINUTE);
    await call(page, "update", { id: created.id, title: "Roadmap" });

    // undo it and its undo within the session, each a revision of its own
    const undo = async () => {
        const { items } = await call(revision, "list", {});
        const [latest] = items.toSorted((left, right) => right.startedAt - left.startedAt);
        const { id } = present(latest, "the latest revision");
        await call(page, "revert", { id: created.id, of: id });
    };
    await at(31 * MINUTE);
    await undo();
    await at(32 * MINUTE);
    await undo();
    const { items } = await call(revision, "list", {});
    const titles = items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map(({ fields }) => fields["title"]);
    expect(titles).toEqual([
        { before: null, after: "Plan" },
        { before: "Plan", after: "Roadmap" },
        { before: "Roadmap", after: "Plan" },
        { before: "Plan", after: "Roadmap" },
    ]);
});

test("revert a creation and a move to trash", async () => {
    // create a ticket, then take back its newest revision, twice
    const { call, at, environment, store } = await servePages();
    const { id } = await call(ticket, "create", { title: "Plan" });
    const isTrashed = async () => (await call(ticket, "get", { id })).deletedAt !== null;
    const takeBack = async (requestId: string) => {
        const { items } = await call(revision, "list", {});
        const [latest] = items.toSorted((left, right) => right.startedAt - left.startedAt);
        const { id: of } = present(latest, "the latest revision");

        return await call(ticket, "revert", { requestId, id, of });
    };
    await at(30 * MINUTE);
    const trashed = [await takeBack(RequestId.create(environment)), await isTrashed()];

    // refuse writing back a field meanwhile
    const { items } = await call(revision, "list", {});
    const { from } = present(
        items.find(({ kind }) => kind === "update"),
        "the move to trash",
    );
    const refused = await refusal(call(ticket, "revert", { id, at: from }));
    await at(60 * MINUTE);
    const requestId = RequestId.create(environment);
    const restored = [await takeBack(requestId), await isTrashed()];

    // undo the second by its request
    await store.mutate(userContext(users.alice, spaceId, { environment }).access(), {
        id: RequestId.create(environment),
        calls: [ticket.record("undo", { id, request: requestId }, spaceId)],
    });
    const none = { inverse: {}, relations: [], left: [] };
    expect({ trashed, refused, restored, undone: await isTrashed() }).toEqual({
        trashed: [none, true],
        refused: [
            "PRECONDITION_FAILED",
            "TRASH_BLOCKED",
            `cannot change ticket '${id}': in the trash, so call 'restore' first`,
        ],
        restored: [none, false],
        undone: true,
    });
});

test("revert only the fields the caller may write", async () => {
    // share a proposal, then change its title and its guarded budget
    const { call, as, at } = await servePages();
    const { id } = await call(proposal, "create", { title: "Plan", budget: 0 });
    await call(relationship, "create", {
        object: proposal.reference(spaceId, id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    await at(30 * MINUTE);
    await call(proposal, "update", { id, title: "Roadmap", budget: 500 });
    const { items } = await call(revision, "list", {});
    const changed = present(
        items.find((item) => item.startedAt === 30 * MINUTE),
        "the revision of the change",
    );

    // undo it as an editor, then as the owner
    const undo = async () => {
        const { left } = await call(proposal, "revert", { id, of: changed.id });
        const { title, budget } = await call(proposal, "get", { id });

        return { left, title, budget };
    };
    await at(60 * MINUTE);
    as(users.bob);
    const byEditor = await undo();
    as(users.alice);
    const byOwner = await undo();

    // return to the position before the change as the editor
    await call(proposal, "update", { id, title: "Launch", budget: 700 });
    as(users.bob);
    const { left } = await call(proposal, "revert", { id, at: changed.from });
    const { title, budget } = await call(proposal, "get", { id });
    expect({ byEditor, byOwner, returned: { left, title, budget } }).toEqual({
        byEditor: { left: ["budget"], title: "Plan", budget: 500 },
        byOwner: { left: ["title"], title: "Plan", budget: 0 },
        returned: { left: ["budget"], title: "Plan", budget: 700 },
    });
});

test("revert a revision's text until another changes it", async () => {
    // write a body, then change it in two later sessions
    const { call, at } = await servePages();
    const created = await call(document, "create", { title: "Plan" });
    const insert = (text: string, run: string) =>
        call(document, "edit", {
            id: created.id,
            field: "body",
            edits: [{ insert: text, run, start: 0 }],
        });
    await insert("Ship it", "ada");
    const { body: first } = await call(document, "get", { id: created.id });
    const undo = async (startedAt: number) => {
        const { items } = await call(revision, "list", {});
        const { id } = present(
            items.find((item) => item.startedAt === startedAt),
            "the session",
        );
        const { left } = await call(document, "revert", { id: created.id, of: id });

        return left;
    };
    await at(30 * MINUTE);
    await insert("Now ", "bea");
    await call(document, "update", { id: created.id, title: "Roadmap" });
    const { body: second } = await call(document, "get", { id: created.id });
    await at(60 * MINUTE);
    await insert("Then ", "cal");

    // undo the title of the first session, leaving the body the last one changed
    const { body: third } = await call(document, "get", { id: created.id });
    await at(90 * MINUTE);
    const left = await undo(30 * MINUTE);
    const { title, body } = await call(document, "get", { id: created.id });
    expect({ left, title, body }).toEqual({ left: ["body"], title: "Plan", body: third });

    // undo the last session, then the first one's body
    const states = [];
    for (const startedAt of [60 * MINUTE, 30 * MINUTE]) {
        states.push([
            await undo(startedAt),
            (await call(document, "get", { id: created.id })).body,
        ]);
    }
    expect(states).toEqual([
        [[], second],
        [["title"], first],
    ]);
});

test("revert a revision of a board's cards", async () => {
    // add a card, then relabel it and add another in a later session
    const { call, at } = await servePages();
    const created = await call(board, "create", { title: "Sprint" });
    const kept = await call(card, "create", { board: { id: created.id }, label: "One" });
    await at(30 * MINUTE);
    await call(card, "update", { id: kept.id, label: "First" });
    await call(card, "create", { board: { id: created.id }, label: "Two" });

    // undo the later session
    const { items } = await call(revision, "list", {});
    const { id } = present(
        items.find((item) => item.startedAt === 30 * MINUTE),
        "the later session",
    );
    await at(60 * MINUTE);
    const undone = await call(board, "revert", { id: created.id, of: id });
    const cards = await call(card, "list", {});
    expect({ undone, labels: cards.items.map(({ label }) => label) }).toEqual({
        undone: { inverse: {}, relations: ["cards"], left: [] },
        labels: ["One"],
    });
});

test("attribute each run to its writer", async () => {
    // write the body as alice, then as bob once he edits the document
    const { call, as } = await servePages();
    const created = await call(document, "create", { title: "Plan" });
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: [{ insert: "Ship ", run: "ada", start: 0 }],
    });
    await call(relationship, "create", {
        object: document.reference(spaceId, created.id),
        relation: "editor",
        subject: principal.user.reference("universe", users.bob),
    });
    as(users.bob);
    await call(document, "edit", {
        id: created.id,
        field: "body",
        edits: [{ insert: "it", run: "bea", start: 0, after: { run: "ada", offset: 4 } }],
    });

    // list each run with its writer, and refuse bob alice's run
    const chunks = schema
        .looseObject({
            items: schema.array(
                schema.looseObject({
                    field: schema.string(),
                    writers: schema.record(
                        schema.string(),
                        schema.object({
                            writer: schema.string(),
                            createdAt: schema.number(),
                        }),
                    ),
                }),
            ),
        })
        .parse(await call(textChunk, "list", {}));
    const writers = chunks.items.flatMap((chunk) =>
        Object.entries(chunk.writers).map(([run, entry]) => ({
            run,
            writer: entry.writer,
            field: chunk.field,
        })),
    );
    expect(writers.toSorted((left, right) => left.run.localeCompare(right.run))).toEqual([
        {
            run: "ada",
            writer: Subject.key(principal.user.reference("universe", users.alice)),
            field: "body",
        },
        {
            run: "bea",
            writer: Subject.key(principal.user.reference("universe", users.bob)),
            field: "body",
        },
    ]);
    expect(
        await refusal(
            call(document, "edit", {
                id: created.id,
                field: "body",
                edits: [{ insert: "!", run: "ada", start: 5, after: { run: "bea", offset: 1 } }],
            }),
        ),
    ).toEqual(["BAD_REQUEST", "RUN_INVALID", "run 'ada' is invalid: another writer started it"]);
});

test("record the request of a session's first call", async () => {
    // create a page, then change it twice in one session and share it
    const { call, at, store } = await servePages();
    const created = await call(page, "create", { title: "Plan", body: "draft" });
    await at(30 * MINUTE);
    await call(page, "update", { id: created.id, title: "Roadmap" });
    await call(page, "update", { id: created.id, title: "Launch" });
    await call(relationship, "create", {
        object: page.reference(spaceId, created.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });

    // find the audit call of each revision's request
    const { items } = await call(revision, "list", {});
    const recorded = await store.events.query(
        audit.call.eventKind(),
        { scopes: [spaceId] },
        { limit: 100 },
    );
    const calls = recorded.events.map(({ data }) => audit.CallEvent.parse(data));
    const methods = items
        .toSorted((left, right) => left.startedAt - right.startedAt)
        .map(({ kind, requestId }) => [
            kind,
            calls
                .filter(({ execution }) => execution.requestId === requestId)
                .map(({ method }) => method),
        ]);
    expect(methods).toEqual([
        ["create", ["page.create"]],
        ["update", ["page.update"]],
        ["grant", ["relationship.create"]],
    ]);
});

test("undo a revert", () => {
    // restore the title and leave the later body change
    const input = { spaceId, id: "page-1", at: { log: "log", epoch: "epoch", sequence: 3 } };
    const before = { title: "Roadmap", body: "final" };
    const after = { title: "Plan", body: "outline" };
    const { revert } = page.methods;
    if (revert.inverse === undefined) {
        throw new TypeError("the revert has no inverse");
    }
    expect(
        revert.inverse(
            {
                object: page,
                name: "revert",
                input,
                result: { inverse: {}, relations: [], left: [] },
                before,
                after,
                current: { title: "Plan", body: "edited" },
            },
            0,
        ),
    ).toEqual([
        {
            type: page.typeReference,
            method: "update",
            release: page.package.version,
            edition: 1,
            input: { spaceId, id: "page-1", title: "Roadmap" },
        },
    ]);
});

/** Write a position of one log. */
function positionAt(sequence: number) {
    return { log: "log", epoch: "epoch", sequence };
}

test("read what a revision did", () => {
    // change the fields of an object as each kind does
    const caller = principal.user.reference("universe", users.alice);
    const other = principal.user.reference("universe", users.bob);
    const base = { kind: "update", fields: {}, share: null, caller } as const;
    const set = { before: null, after: 1 };
    const cleared = { before: 1, after: null };
    const own = { subject: caller, before: null, after: null };
    const others = { ...own, subject: other };

    expect({
        create: Revision.act({ ...base, kind: "create" }),
        update: Revision.act(base),
        trash: Revision.act({ ...base, fields: { deletedAt: set } }),
        untrash: Revision.act({ ...base, fields: { deletedAt: cleared } }),
        revert: Revision.act({ ...base, kind: "revert" }),
        archive: Revision.act({ ...base, fields: { archivedAt: set } }),
        unarchive: Revision.act({ ...base, fields: { archivedAt: cleared } }),
        grant: Revision.act({ ...base, kind: "grant", share: others }),
        revoke: Revision.act({ ...base, kind: "revoke", share: others }),
        join: Revision.act({ ...base, kind: "grant", share: own }),
        leave: Revision.act({ ...base, kind: "revoke", share: own }),
    }).toEqual({
        create: "created",
        update: "edited",
        trash: "deleted",
        untrash: "restored",
        revert: "restored",
        archive: "archived",
        unarchive: "unarchived",
        grant: "shared",
        revoke: "unshared",
        join: "joined",
        leave: "left",
    });
});
