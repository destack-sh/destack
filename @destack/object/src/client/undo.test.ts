import { TaskGroup } from "@destack/environment";
import { worldTelemetry } from "../test/world.ts";
import { testSimulation, testIdentity, testEvents, TestObjectStore } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { PackageVersion } from "@destack/package";
import { expect, onTestFinished, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { defineDatabase, eq, TABLE } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { definePackage } from "@destack/object";
import { ObjectReference, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { DeviceReplica } from "../device/index.ts";
import {
    defineObject,
    field,
    type Step,
    tablesOf,
    archivable,
    nested,
    trashable,
    shareable,
    suspendable,
} from "../index.ts";
import { defineServer } from "../server/index.ts";
import { found, present, schema } from "@destack/schema";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { note, notebook } from "../test/note.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { principal, relation } from "@destack/access";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { testLocal } from "../test/server.ts";
import { Subscription } from "./query.ts";
import { CallError } from "../error/call.ts";

/** Folders with pages. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** Refer to a folder by its identifier. */
function folderOf(id: string) {
    return { packageId: folder.package.id, type: "folder", id };
}

/** Pages with every trait that undo inverts. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: {
            title: field.string(),
            body: field.string().optional(),
            status: field.state({
                initial: "draft",
                final: [],
                transitions: {
                    publish: { from: ["draft"], to: "published", permission: "write" },
                    retract: { from: ["published"], to: "draft", permission: "write" },
                },
            }),
        },
        access: {
            permissions: ["read", "write"],
        },
        traits: [
            nested({ in: folder, add: "write", move: "write" }),
            trashable({ by: "write" }),
            archivable({ by: "write" }),
            shareable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create(),
        createMany: method.createMany({ fields: ["title"] }),
        update: method.update(),
        deleteMany: method.deleteMany({ match: ["status"] }),
        announce: method.mutation({ title: t`Announce`, permission: "write" }),
    }),
);

/** Tallies with an exact count, stored as an exact integer. */
const tally = defineObject(
    {
        name: "tally",
        plural: "tallies",
        title: t`${plural(argument("count"), { one: "tally", other: "tallies" })}`,
        scope: space,
        fields: { count: field.bigint(), label: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Sprints whose wrap finishes them and moves their open items to another sprint. */
const sprint = defineObject(
    {
        name: "sprint",
        plural: "sprints",
        title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
        scope: space,
        fields: {
            title: field.string(),
            startsAt: field.time(),
            endsAt: field.time().optional(),
            itemCount: field.rollup("count", "items"),
            status: field
                .state({
                    initial: "running",
                    final: ["finished"],
                    moves: "any",
                    states: { running: { title: t`Running` }, finished: { title: t`Finished` } },
                    transitions: {
                        finish: {
                            from: ["running"],
                            to: "finished",
                            permission: "write",
                            fields: ["endsAt"],
                        },
                    },
                })
                .labeled(t`status`),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        wrap: method.mutation({
            title: t`Wrap`,
            permission: "write",
            input: schema.object({ endsAt: schema.number(), next: ObjectReference }),
            inverse: () => [],
            isPredicted: true,
        }),
    }),
).implement({
    methods: {
        // finish the sprint, then move its open items to the next
        wrap: async (call) => {
            const where = {
                sprint: { id: schema.identifier("sprint").parse(call.id) },
                status: "open",
            } as const;
            const open = await call.read(item).findMany({ where });
            const finish = sprint.record(
                "finish",
                { id: call.id, endsAt: call.input.endsAt },
                call.scope,
            );
            const moves = open.map((row) =>
                item.record("update", { id: row.id, sprint: call.input.next }, call.scope),
            );
            await call.mutate(call.caller, [finish, ...moves]);

            return call.target;
        },
    },
});

/** Sprint items, open or done. */
const item = defineObject(
    {
        name: "item",
        plural: "items",
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: space,
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]),
            sprint: field.reference(() => sprint).optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Stamps with their bytes stored as binary, an ink over columns, and a shape of a kind. */
const stamp = defineObject(
    {
        name: "stamp",
        plural: "stamps",
        title: t`${plural(argument("count"), { one: "stamp", other: "stamps" })}`,
        scope: space,
        fields: {
            bytes: field.binary(),
            label: field.string(),
            ink: field.struct({ color: field.string(), width: field.number() }),
            shape: field.variant({
                round: { title: t`Round`, members: { radius: field.number() } },
                square: { title: t`Square`, members: { side: field.number() } },
            }),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Badges unique by label, whose creation of a taken label changes that badge's colour. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
        scope: space,
        fields: { label: field.string(), color: field.string() },
        constraints: { label: { kind: "unique", on: ["scope", "label"] } },
        traits: [shareable({}), suspendable({ by: "write" })],
    },
    (method) => ({
        create: method.create({
            onConflict: { key: "label", update: ["color"] },
        }),
        update: method.update(),
        delete: method.delete(),
    }),
);

/** Desks each person keeps once per label, whose creation of a kept label moves that desk. */
const desk = defineObject(
    {
        name: "desk",
        plural: "desks",
        title: t`${plural(argument("count"), { one: "desk", other: "desks" })}`,
        scope: space,
        fields: {
            owner: field.subject().caller(),
            label: field.string(),
            color: field.string(),
        },
        constraints: { person: { kind: "unique", on: ["owner", "label"] } },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({
        create: method.create({ onConflict: { key: "person", update: ["color"] } }),
    }),
);

/** Preferences whose writes undo leaves alone, beside a title undo takes back. */
const preference = defineObject(
    {
        name: "preference",
        plural: "preferences",
        title: t`${plural(argument("count"), { one: "preference", other: "preferences" })}`,
        scope: space,
        fields: { value: field.string() },
        access: { permissions: ["write"] },
    },
    (method) => ({
        create: method.create({ isUndoable: false }),
        update: method.update(),
        delete: method.delete({ isUndoable: false }),
    }),
);

/** Serve a space's badges to a device. */
async function serveBadges() {
    // serve a space's badges
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { badge }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const badges = definePackage({ ...testIdentity, objects: [badge] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(badges, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(badges) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // open a device that pushes and follows
    const local = await TestDatabase.create(DeviceReplica.tables({ badge }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { badge });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { badge },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(badges, { scope: spaceId }),
    });
    client.$collection(badge).findMany().subscribe();
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));
    const read = async (database: DatabaseConnection) =>
        database
            .select({
                label: badge.table.label,
                color: badge.table.color,
                revision: badge.table.revision,
            })
            .from(badge.table);

    return { client, storage, loops, read };
}

test("leave methods alone that undo skips", () => {
    // drop the inverse of the creation and deletion, keeping the update's
    const { create, update, delete: remove } = preference.methods;

    expect([create.inverse, update.inverse === undefined, remove.inverse]).toEqual([
        undefined,
        false,
        undefined,
    ]);
});

test("invert trait methods", () => {
    // invert a call of the page type
    const target = { spaceId: "space-1", id: "page-1" };
    const methods = new Map(Object.entries(page.methods));
    const invert = (name: string, step: Omit<Step, "object" | "name">) =>
        found(methods, name).inverse?.(
            {
                object: page,
                name,
                ...step,
            },
            0,
        );

    // delete a created page, restore a deleted one, and delete a restored one again
    expect([
        invert("create", { input: { spaceId: "space-1", title: "A" }, after: { id: "page-1" } }),
        invert("delete", { input: target }),
        invert("restore", { input: target }),
    ]).toEqual([
        [
            {
                type: page.typeReference,
                method: "delete",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
        [
            {
                type: page.typeReference,
                method: "restore",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
        [
            {
                type: page.typeReference,
                method: "delete",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
    ]);

    // delete each page a bulk creation created, and leave a bulk deletion undoable by nothing
    const created = { spaceId: "space-1", id: "page-2" };
    expect([
        invert("createMany", {
            input: { spaceId: "space-1", items: [{ title: "A" }, { title: "B" }] },
            result: { ids: ["page-1", "page-2"] },
        }),
        invert("deleteMany", { input: { spaceId: "space-1", where: { status: "draft" } } }),
    ]).toEqual([
        [
            {
                type: page.typeReference,
                method: "delete",
                release: page.package.version,
                edition: 1,
                input: target,
            },
            {
                type: page.typeReference,
                method: "delete",
                release: page.package.version,
                edition: 1,
                input: created,
            },
        ],
        undefined,
    ]);

    // restore only fields unchanged since
    const update = {
        input: { ...target, title: "B", body: "x" },
        before: { title: "A", body: null },
        after: { title: "B", body: "x" },
    };
    expect([
        invert("update", { ...update, current: { title: "B", body: "y" } }),
        invert("update", { ...update, current: { title: "C", body: "y" } }),
        invert("update", update),
    ]).toEqual([
        [
            {
                type: page.typeReference,
                method: "update",
                release: page.package.version,
                edition: 1,
                input: { ...target, title: "A" },
            },
        ],
        undefined,
        undefined,
    ]);

    // restore a state an update moved with the other fields it wrote
    const moved = {
        input: { ...target, title: "B", status: "published" },
        before: { title: "A", status: "draft" },
        after: { title: "B", status: "published" },
    };
    expect(invert("update", { ...moved, current: moved.after })).toEqual([
        {
            type: page.typeReference,
            method: "update",
            release: page.package.version,
            edition: 1,
            input: { ...target, title: "A", status: "draft" },
        },
    ]);

    // move back under the parent the page left, and transition back to the state it left
    expect([
        invert("move", {
            input: { ...target, parent: folderOf("folder-2") },
            before: { parent: folderOf("folder-1") },
        }),
        invert("publish", { input: target, before: { status: "draft" } }),
        invert("retract", { input: target, before: { status: "published" } }),
    ]).toEqual([
        [
            {
                type: page.typeReference,
                method: "move",
                release: page.package.version,
                edition: 1,
                input: { ...target, parent: folderOf("folder-1") },
            },
        ],
        [
            {
                type: page.typeReference,
                method: "retract",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
        [
            {
                type: page.typeReference,
                method: "publish",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
    ]);

    // undo archive and unarchive only
    expect([
        invert("archive", { input: target }),
        invert("unarchive", { input: target }),
        invert("announce", { input: target }),
    ]).toEqual([
        [
            {
                type: page.typeReference,
                method: "unarchive",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
        [
            {
                type: page.typeReference,
                method: "archive",
                release: page.package.version,
                edition: 1,
                input: target,
            },
        ],
        undefined,
    ]);
});

test("undo and redo updates and creations", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const device = await openDevice(users.alice);
    device.online();
    // create a note, retitle it and write its text, both confirmed
    const created = device.client.note.create({ title: "Draft" });
    const { id } = await created.predicted;
    await created;
    await device.client.note.update({ id, title: "Plan", text: "first" });
    const read = async (client: DeviceReplica) => {
        const [row] = await client.$database
            .select({
                title: note.table.title,
                text: note.table.text,
                deletedAt: note.table.deletedAt,
            })
            .from(note.table)
            .where(eq(note.table.id, id));

        return row;
    };

    // undo the update, restoring only the untouched title
    await alice.note.update({
        spaceId,
        id,
        text: "second",
    });
    await expect.poll(() => read(device.client)).toMatchObject({ text: "second" });
    await device.client.$undoStack.undo();
    expect(await read(device.client)).toEqual({
        title: "Draft",
        text: "second",
        deletedAt: null,
    });

    // undo the creation into the trash and redo it
    const trashed = async () =>
        (await alice.note.findMany({ scope: spaceId, deleted: "only" })).map((row) => row.id);
    await device.client.$undoStack.undo();
    expect([await read(device.client), await trashed()]).toEqual([undefined, [id]]);
    await device.client.$undoStack.redo();
    await expect.poll(() => read(device.client)).toMatchObject({ deletedAt: null });
    expect(await trashed()).toEqual([]);

    // redo the update, leave nothing to redo, and undo both done entries by two quick undos
    await device.client.$undoStack.redo();
    expect(await read(device.client)).toEqual({
        title: "Plan",
        text: "second",
        deletedAt: null,
    });
    expect(await device.client.$undoStack.redo().predicted).toBe(false);
    const quick = [device.client.$undoStack.undo(), device.client.$undoStack.undo()];
    expect(await Promise.all(quick.map((undone) => undone.predicted))).toEqual([true, true]);
    await Promise.all(quick.map((undone) => undone));
    expect(await device.client.$undoStack.undo().predicted).toBe(false);
    await device.client.$close();
    expect(device.errors).toEqual([]);
});

test("share an outbox across scopes", async () => {
    // open alice's client of her own scope offline, and the space's client over its database
    const { connection, environment } = await serveNotes();
    const storage = await TestDatabase.create([], {
        environment,
        dialect: "sqlite",
        storage: "file",
    });
    const caller = principal.user.reference("universe", users.alice);
    await DeviceReplica.migrate(storage.database, caller.id, { notebook, note });
    const base = await DeviceReplica.open({
        database: storage.database,
        objects: { notebook, note },
        scope: caller.id,
        caller,
        environment,
        remote: connection(users.alice).at(caller.id),
        publisher: (scope) => connection(users.alice).at(scope),
    });
    const scoped = await base.$at(spaceId);
    onTestFinished(async () => {
        await scoped.$close();
        await base.$close();
    });

    // create a note in the space, predicted at once and queued in the base's outbox
    const created = scoped.note.create({ title: "Draft" });
    await created.predicted;
    const queued = (await base.$inspect()).mutations.pending.length;
    const undo = {
        space: (await scoped.$undoStack.latest("done"))?.scope,
        own: await base.$undoStack.latest("done"),
    };

    // push it from the base, which runs the shared outbox, refusing to run the scope's client
    const stopping = new AbortController();
    const tasks = new TaskGroup(stopping.signal);
    tasks.run((signal) => base.$push(signal));
    await created;
    stopping.abort();
    await tasks.join();
    const refused = await scoped.$run(stopping.signal).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // expect the one queued mutation, the space's undo entry alone, and the scope client's refusal
    expect({ queued, undo, refused }).toEqual({
        queued: 1,
        undo: { space: spaceId, own: undefined },
        refused: `cannot run client '${spaceId}': its base client runs it`,
    });
});

test("group updates per note", async () => {
    const simulation = testSimulation();
    const { openDevice, environment } = await serveNotes({ simulation });
    const device = await openDevice(users.alice);
    device.online();
    const notes = device.client.$collection(note);
    const titles = async () => {
        const rows = await device.client.$database
            .select({ id: note.table.id, title: note.table.title })
            .from(note.table);

        return Object.fromEntries(rows.map((row) => [row.id, row.title]));
    };

    // create two notes, then pause
    const first = await notes.create({ title: "a" }).predicted;
    const second = await notes.create({ title: "b" }).predicted;
    await simulation.jump(environment.clock.now() + 1000);

    // retitle the first note three times, then the second once, again after a close, and again after a pause
    for (const title of ["a1", "a2", "a3"]) {
        await notes.update({ id: first.id, title }).predicted;
    }
    await notes.update({ id: second.id, title: "b1" }).predicted;
    await device.client.$undoStack.close();
    await notes.update({ id: second.id, title: "b2" }).predicted;
    await simulation.jump(environment.clock.now() + 1000);
    await notes.update({ id: second.id, title: "b3" });

    // undo the pause's update, the closed one, the second note's first one, then the first note's three at once
    const undone = [];
    for (let step = 0; step < 4; step += 1) {
        await device.client.$undoStack.undo();
        undone.push(await titles());
    }
    expect(undone).toEqual([
        { [first.id]: "a3", [second.id]: "b2" },
        { [first.id]: "a3", [second.id]: "b1" },
        { [first.id]: "a3", [second.id]: "b" },
        { [first.id]: "a", [second.id]: "b" },
    ]);
    expect(device.errors).toEqual([]);
});

test("undo a mutation of several calls in one step", async () => {
    const simulation = testSimulation();
    const { openDevice, environment } = await serveNotes({ simulation });
    const device = await openDevice(users.alice);
    device.online();
    const notes = device.client.$collection(note);
    const titles = async () => {
        // read each note's title, a trashed one as null
        const rows = await device.client.$database
            .select({ id: note.table.id, title: note.table.title, deletedAt: note.table.deletedAt })
            .from(note.table);

        return Object.fromEntries(
            rows.map((row) => [row.id, row.deletedAt === null ? row.title : null]),
        );
    };

    // create two notes, then pause
    const kept = await notes.create({ title: "a" }).predicted;
    const gone = await notes.create({ title: "b" }).predicted;
    await simulation.jump(environment.clock.now() + 1000);

    // create a third, retitle the first and delete the second in one mutation
    const created = await device.client.$mutation(async (mutation) => {
        const writer = mutation.collection(note);
        const added = await writer.create({ title: "c" });
        await writer.update({ id: kept.id, title: "a1" });
        await writer.delete({ id: gone.id });

        return added;
    }).predicted;
    const changed = await titles();

    // undo all three calls at once
    await device.client.$undoStack.undo();
    expect({ changed, undone: await titles() }).toEqual({
        changed: { [kept.id]: "a1", [gone.id]: null, [created.id]: "c" },
        undone: { [kept.id]: "a", [gone.id]: "b" },
    });
    expect(device.errors).toEqual([]);
});

test("compose queued updates per group", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const device = await openDevice(users.alice);
    const notes = device.client.$collection(note);
    const queued = async () =>
        (await device.client.$prediction.pending(device.client.$database)).map((mutation) =>
            mutation.calls.map((call) => [call.method, call.input["title"]]),
        );

    // create a note, retitle it three times, then once more after a close, all offline
    const created = notes.create({ title: "a" });
    const { id } = await created.predicted;
    await device.client.$undoStack.close();
    const retitles = ["a1", "a2", "a3"].map((title) => notes.update({ id, title }));
    await Promise.all(retitles.map((retitled) => retitled.predicted));
    await device.client.$undoStack.close();
    const closed = notes.update({ id, title: "a4" });
    await closed.predicted;
    expect(await queued()).toEqual([[["create", "a"]], [["update", "a3"]], [["update", "a4"]]]);

    // execute each composed mutation once, confirming every call in it
    device.online();
    await Promise.all([created, ...retitles, closed].map((submitted) => submitted));
    expect((await alice.note.get({ scope: spaceId, id })).title).toBe("a4");

    // undo the closed update, then the three composed ones at once
    await device.client.$undoStack.undo();
    await device.client.$undoStack.undo();
    expect((await alice.note.get({ scope: spaceId, id })).title).toBe("a");
    expect(device.errors).toEqual([]);
});

test("compose drag updates efficiently", async () => {
    const simulation = testSimulation();
    const { openDevice } = await serveNotes({ simulation });
    const device = await openDevice(users.alice);
    const notes = device.client.$collection(note);
    const { id } = await notes.create({ title: "0" }).predicted;
    await device.client.$undoStack.close();

    // count the device's statements for one update of the note, once earlier work settled
    const counted = async (title: string) => {
        await simulation.idle();
        const before = await Recording.read(simulation.telemetry);
        await notes.update({ id, title }).predicted;

        return (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(device.storage.database));
    };

    // start the drag, then count its second and its six hundredth update, ten seconds at 60 Hz
    await counted("1");
    const second = await counted("2");
    for (let index = 3; index < 600; index += 1) {
        await notes.update({ id, title: String(index) }).predicted;
    }
    const last = await counted("600");

    // compose every update into the one queued mutation, at a constant cost
    const queued = await device.client.$prediction.pending(device.client.$database);
    expect(queued.map((mutation) => mutation.calls.map((call) => call.input["title"]))).toEqual([
        ["0"],
        ["600"],
    ]);
    expect(last).toBe(second);
});

test("track undo availability", async () => {
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice);
    const stopping = new AbortController();
    const watched = device.client.$undoStack.watch(stopping.signal);
    const next = async () => {
        const step = await watched.next();
        if (step.done === true) {
            throw new TypeError("the stacks stopped before the next change");
        }

        return step.value;
    };

    // read the empty stacks, then after a creation and its undo
    const empty = await next();
    await device.client.note.create({ title: "Draft" }).predicted;
    const created = await next();
    const group = (await device.client.$undoStack.latest("done"))?.group;
    await device.client.$undoStack.undo().predicted;
    const undone = await next();
    stopping.abort();
    await watched.return(undefined);

    // keep the creation's group on the stacks across its undo
    expect([empty, created, undone]).toEqual([
        { canUndo: false, canRedo: false, groups: [] },
        { canUndo: true, canRedo: false, groups: [group] },
        { canUndo: false, canRedo: true, groups: [group] },
    ]);
    await device.client.$close();
});

test("redo past changes the home refused", async () => {
    // create a note and undo it, then delete the note that is gone twice before an answer
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice);
    const stopping = new AbortController();
    const running = device.client.$run(stopping.signal).catch(() => undefined);
    const { id } = await device.client.note.create({ title: "Draft" });
    const { id: kept } = await device.client.note.create({ title: "Kept" });
    await device.client.note.delete({ id: kept });
    await device.client.$undoStack.undo();
    await device.client.$undoStack.undo();
    await device.client.$undoStack.undo();
    const refusals = await Promise.all(
        [device.client.note.delete({ id }), device.client.note.delete({ id: kept })].map(
            async (submission) =>
                await submission.then(
                    () => undefined,
                    (error: unknown) => CallError.of(error)?.code,
                ),
        ),
    );

    // redo the first creation
    const isRedone = await device.client.$undoStack.redo();
    const notes = await device.client.note.findMany({});
    stopping.abort();
    await running;
    await device.client.$close();

    expect([refusals, isRedone, notes.map(({ title }) => title)]).toEqual([
        ["PRECONDITION_FAILED", "PRECONDITION_FAILED"],
        true,
        ["Draft"],
    ]);
});

test("undo and redo a suspension only the home runs", async () => {
    // suspend a badge at the home
    const { client, loops } = await serveBadges();
    const { id } = await client.badge.create({ label: "Lead", color: "red" });
    await client.badge.suspend({ id });
    const isSuspended = async () => {
        const row = present(await client.badge.findFirst({ where: { id } }), "the badge");

        return row.suspendedAt !== null;
    };
    const suspended = await isSuspended();

    // undo it, then redo it
    await client.$undoStack.undo();
    const undone = await isSuspended();
    await client.$undoStack.redo();
    const redone = await isSuspended();
    await loops.close();
    await client.$close();

    expect({ suspended, undone, redone }).toEqual({ suspended: true, undone: false, redone: true });
});

test("leave redo entries behind once a change after them is accepted", async () => {
    // undo a note, create another the home accepts, then delete the first, which it refuses
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice);
    const stopping = new AbortController();
    const running = device.client.$run(stopping.signal).catch(() => undefined);
    const { id } = await device.client.note.create({ title: "Draft" });
    await device.client.$undoStack.undo();
    await device.client.note.create({ title: "Next" });
    const refusal = await device.client.note.delete({ id }).then(
        () => undefined,
        (error: unknown) => CallError.of(error)?.code,
    );

    // find nothing to redo
    const isRedone = await device.client.$undoStack.redo();
    const notes = await device.client.note.findMany({});
    stopping.abort();
    await running;
    await device.client.$close();

    expect([refusal, isRedone, notes.map(({ title }) => title)]).toEqual([
        "PRECONDITION_FAILED",
        false,
        ["Next"],
    ]);
});

test("keep the last hundred groups", async () => {
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice);

    // create a hundred and one notes offline, each its own group
    for (let count = 0; count < 101; count += 1) {
        await device.client.note.create({ title: `${count}` }).predicted;
    }

    // read the groups left, all but the first, by the titles they created
    const kept = device.client.$undoStack.entries;
    const Created = schema.tuple([
        schema.looseObject({ input: schema.looseObject({ title: schema.string() }) }),
    ]);
    const titles = kept.map((entry) => Created.parse(entry.steps)[0].input.title);
    expect(titles.toSorted()).toEqual(
        Array.from({ length: 100 }, (_, count) => `${count + 1}`).toSorted(),
    );
    await device.client.$close();
});

test("undo an exact integer", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the tallies of a space
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { tally }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const tallies = definePackage({
        ...testIdentity,
        objects: [tally],
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(tallies, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(tallies) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // store the space's tallies on a device that pushes and follows
    const local = await TestDatabase.create(DeviceReplica.tables({ tally }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { tally });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { tally },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(tallies, { scope: spaceId }),
    });
    client.$collection(tally).findMany().subscribe();
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));

    // create a tally beyond the exact range of numbers and change its count and label
    const created = client.tally.create({ count: (2n ** 62n).toString(), label: "a" });
    const { id } = await created.predicted;
    await created;
    await client.tally.update({ id, count: "-7", label: "b" });

    // undo the change on the device and through the server
    await client.$undoStack.undo();
    const read = async (database: DatabaseConnection) =>
        database
            .select({ count: tally.table.count, label: tally.table.label })
            .from(tally.table)
            .where(eq(tally.table.id, id));
    await loops.close();
    expect([
        await read(client.$database),
        await read(storage.database),
        worldTelemetry(client.$environment).exceptions(),
    ]).toEqual([[{ count: 2n ** 62n, label: "a" }], [{ count: 2n ** 62n, label: "a" }], []]);
    await client.$close();
});

test("undo and redo a call's nested updates in one entry", async () => {
    // serve sprints and items on a syncing device
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { sprint, item }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const sprints = definePackage({ ...testIdentity, objects: [sprint, item] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(sprints, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(sprints) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const local = await TestDatabase.create(DeviceReplica.tables({ sprint, item }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { sprint, item });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { sprint, item },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(sprints, { scope: spaceId }),
    });
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));

    // finish a sprint, moving its two open items to the next
    const first = await client.sprint.create({ title: "One", startsAt: 5 }).predicted;
    const next = await client.sprint.create({ title: "Two", startsAt: 6 }).predicted;
    const at = sprint.reference(spaceId, first.id);
    await client.item.create({ title: "Draft", status: "open", sprint: at }).predicted;
    await client.item.create({ title: "Plan", status: "open", sprint: at }).predicted;

    // follow the first sprint by its identifier, as an inspector does
    const watched = client.sprint.findMany({ where: { id: { in: [first.id] } } }).subscribe();
    onTestFinished(() => watched.close());
    await watched.ready;

    // read the first sprint alone, so the replica lacks the next
    await client.sprint.findFirst({ where: { id: first.id } });
    await client.sprint.wrap({
        id: first.id,
        endsAt: 1,
        next: sprint.reference(spaceId, next.id),
    });
    const read = async () => [
        (await client.sprint.findFirst({ where: { id: first.id } }))?.status,
        ...(await client.item.findMany({ orderBy: { title: "asc" } })).map((row) => row.sprint?.id),
    ];
    const finished = await read();

    // undo the finish in one entry, then redo it
    await client.$undoStack.undo();
    const undone = await read();
    const followed = (await watched.read()).map((row) => [row.title, row.status]);
    const restored = await client.sprint.findFirst({ where: { id: first.id } });
    await client.$undoStack.redo();
    const redone = await read();
    await loops.close();

    expect({ finished, undone, followed, redone }).toEqual({
        finished: ["finished", next.id, next.id],
        undone: ["running", first.id, first.id],
        followed: [["One", "running"]],
        redone: ["finished", next.id, next.id],
    });

    // expect the sprint's whole row back
    const { revision, updatedAt, statusChangedAt, updatedBy, ...kept } = present(
        restored,
        "the sprint",
    );
    const { revision: _, updatedAt: __, statusChangedAt: ___, updatedBy: ____, ...was } = first;
    expect(kept).toEqual({ ...was, itemCount: 2 });
    await client.$close();
});

test("undo a wrap of items the device never read", async () => {
    // serve sprints and items on a syncing device
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { sprint, item }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const sprints = definePackage({ ...testIdentity, objects: [sprint, item] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(sprints, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(sprints) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const local = await TestDatabase.create(DeviceReplica.tables({ sprint, item }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { sprint, item });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { sprint, item },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(sprints, { scope: spaceId }),
    });
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));

    // give the first sprint an item on the device and one straight at the space
    const first = await client.sprint.create({ title: "One", startsAt: 5 });
    const next = await client.sprint.create({ title: "Two", startsAt: 6 });
    const at = sprint.reference(spaceId, first.id);
    await client.item.create({ title: "Draft", status: "open", sprint: at });
    const remote = served.as(users.alice).client(sprints);
    await remote.item.create({ spaceId, title: "Plan", status: "open", sprint: at });

    // read both sprints and only the device's own item
    await client.sprint.findMany({});
    await client.item.findMany({ where: { title: "Draft" } });

    // follow the first sprint while finishing it, then stop
    const before = client.sprint.findMany({ where: { id: { in: [first.id] } } }).subscribe();
    await before.ready;

    // finish it into the next, then undo once the space moved both
    await client.sprint.wrap({
        id: first.id,
        endsAt: 1,
        next: sprint.reference(spaceId, next.id),
    });
    await before.close();
    await client.$undoStack.undo();

    // follow the first sprint again once undone
    const watched = client.sprint.findMany({ where: { id: { in: [first.id] } } }).subscribe();
    onTestFinished(() => watched.close());
    const stopping = new AbortController();
    let followed: unknown[] = [];
    for await (const rows of Subscription.values(watched, stopping.signal)) {
        followed = rows.map((row) => [row.title, row.status, row.startsAt]);
        break;
    }
    await loops.close();
    expect(followed).toEqual([["One", "running", 5]]);

    // read both items back in the first sprint at the space
    const items = await remote.item.findMany({ orderBy: { title: "asc" }, scope: spaceId });
    expect(items.map((row) => [row.title, row.sprint?.id])).toEqual([
        ["Draft", first.id],
        ["Plan", first.id],
    ]);
    await client.$close();
});

test("undo binary, struct and variant fields", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the stamps of a space
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { stamp }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const stamps = definePackage({
        ...testIdentity,
        objects: [stamp],
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(stamps, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(stamps) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // store the space's stamps on a device that pushes and follows
    const local = await TestDatabase.create(DeviceReplica.tables({ stamp }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { stamp });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { stamp },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(stamps, { scope: spaceId }),
    });
    client.$collection(stamp).findMany().subscribe();
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));

    // create a stamp of every byte value and change its bytes, label, ink and shape
    const original = Uint8Array.from({ length: 256 }, (_, index) => index);
    const ink = { color: "red", width: 1 };
    const shape = { kind: "round" as const, radius: 2 };
    const created = client.stamp.create({ bytes: original.toBase64(), label: "a", ink, shape });
    const { id } = await created.predicted;
    await created;
    await client.stamp.update({
        id,
        bytes: Uint8Array.of(7).toBase64(),
        label: "b",
        ink: { color: "blue", width: 3 },
        shape: { kind: "square", side: 4 },
    });

    // undo the change on the device and through the server
    await client.$undoStack.undo();
    const read = async (database: DatabaseConnection) =>
        (await database.select().from(stamp.table).where(eq(stamp.table.id, id))).map((row) => {
            const record = stamp.table[TABLE].record(row);

            return {
                bytes: row.bytes,
                label: row.label,
                ink: record["ink"],
                shape: record["shape"],
            };
        });
    await loops.close();
    const restored = { bytes: original, label: "a", ink, shape };
    expect([
        await read(client.$database),
        await read(storage.database),
        worldTelemetry(client.$environment).exceptions(),
    ]).toEqual([[restored], [restored], []]);
    await client.$close();
});

test("upsert over a pending creation", async () => {
    // run in a new world, serving the desks of a space
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { desk }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const desks = definePackage({ ...testIdentity, objects: [desk] });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(desks, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(desks) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // store the space's desks on a device that pushes and follows
    const local = await TestDatabase.create(DeviceReplica.tables({ desk }), {
        environment: world,
        dialect: "sqlite",
        storage: "file",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, spaceId, { desk });
    const client = await DeviceReplica.open({
        environment: world,
        database: local.database,
        objects: { desk },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: served.as(users.alice).connect(desks, { scope: spaceId }),
    });
    client.$collection(desk).findMany().subscribe();
    const loops = new TaskGroup();
    loops.run((signal) => client.$follow(signal));
    loops.run((signal) => client.$push(signal));
    const read = async (database: DatabaseConnection) =>
        database
            .select({
                label: desk.table.label,
                color: desk.table.color,
                revision: desk.table.revision,
            })
            .from(desk.table);

    // create a desk, then again by its label before the first is confirmed
    const first = client.desk.create({ label: "ops", color: "red" });
    const created = await first.predicted;
    const second = client.desk.create({ label: "ops", color: "blue" });
    const updated = await second.predicted;
    await Promise.all([first, second]);
    const upserted = [await read(client.$database), await read(storage.database)];
    await loops.close();

    // land the second on the first desk, on the device and at the home
    expect({
        isSame: updated.id === created.id,
        upserted,
        exceptions: worldTelemetry(client.$environment).exceptions(),
    }).toEqual({
        isSame: true,
        upserted: [
            [{ label: "ops", color: "blue", revision: 2 }],
            [{ label: "ops", color: "blue", revision: 2 }],
        ],
        exceptions: [],
    });
});

test("undo an upsert", async () => {
    // serve the badges of a space to a device
    const { client, storage, loops, read } = await serveBadges();

    // create a badge, then again by its label in another colour, then in the same, one undo each
    const first = client.badge.create({ label: "ops", color: "red" });
    const created = await first.predicted;
    await first;
    await client.$undoStack.close();
    const second = client.badge.create({ label: "ops", color: "blue" });
    const updated = await second.predicted;
    await second;
    await client.$undoStack.close();
    const third = client.badge.create({ label: "ops", color: "blue" });
    const kept = await third.predicted;
    await third;
    const upserted = [await read(client.$database), await read(storage.database)];

    // undo the changed upsert past the unchanged one, which has nothing to undo, then the creation
    await client.$undoStack.undo();
    const restored = [await read(client.$database), await read(storage.database)];
    await client.$undoStack.undo();
    const undone = [await read(client.$database), await read(storage.database)];
    await loops.close();

    // land each upsert on the first badge, writing a revision only for the changed colour
    expect({
        ids: [updated.id, kept.id].map((id) => id === created.id),
        upserted,
        restored,
        undone,
        exceptions: worldTelemetry(client.$environment).exceptions(),
    }).toEqual({
        ids: [true, true],
        upserted: [
            [{ label: "ops", color: "blue", revision: 2 }],
            [{ label: "ops", color: "blue", revision: 2 }],
        ],
        restored: [
            [{ label: "ops", color: "red", revision: 3 }],
            [{ label: "ops", color: "red", revision: 3 }],
        ],
        undone: [[], []],
        exceptions: [],
    });
    await client.$close();
});

test("show an undone upsert while its change is confirmed", async () => {
    // create a badge at the home
    const { client, loops, read } = await serveBadges();
    await client.badge.create({ label: "ops", color: "red" });
    await client.$undoStack.close();

    // change its color and undo the change before the home confirms either
    const changed = client.badge.create({ label: "ops", color: "blue" });
    await changed.predicted;
    const undone = client.$undoStack.undo();
    await undone.predicted;

    // read the badge at each step until the home confirmed both
    const shown = [await read(client.$database)];
    await changed;
    shown.push(await read(client.$database));
    await undone;
    shown.push(await read(client.$database));
    await loops.close();

    // show the first color throughout
    expect(shown.map((badges) => badges.map(({ color }) => color))).toEqual([
        ["red"],
        ["red"],
        ["red"],
    ]);
    await client.$close();
});

test("skip the redo of a final removal", async () => {
    // create and suspend a badge, which has no trash, then undo both
    const { client, loops } = await serveBadges();
    const { id } = await client.badge.create({ label: "ops", color: "red" });
    await client.$undoStack.close();
    await client.badge.suspend({ id });
    const undone = [await client.$undoStack.undo(), await client.$undoStack.undo()];
    const redone = await client.$undoStack.latest("undone");
    const isRedone = await client.$undoStack.redo();
    const rows = await client.badge.findMany({});
    await loops.close();

    // expect the badge deleted for good and nothing to redo
    expect({ undone, redone, isRedone, rows }).toEqual({
        undone: [true, true],
        redone: undefined,
        isRedone: false,
        rows: [],
    });
    await client.$close();
});

test("skip final removals", async () => {
    // serve the badges of a space to a device
    const { client, loops } = await serveBadges();

    // create a badge, then delete it for good
    const created = await client.badge.create({ label: "ops", color: "red" }).predicted;
    await client.$undoStack.close();
    const group = (await client.$undoStack.latest("done"))?.group;
    await client.badge.delete({ id: created.id }).predicted;
    const latest = (await client.$undoStack.latest("done"))?.group;
    await loops.close();

    // expect the creation as the latest group
    expect({ isDestructive: badge.isDestructive("delete"), latest }).toEqual({
        isDestructive: true,
        latest: group,
    });
    await client.$close();
});
