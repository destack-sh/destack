import { fullGC } from "bun:jsc";
import { TaskGroup } from "@destack/environment";
import { worldTelemetry } from "../test/world.ts";
import {
    testSimulation,
    testEvents,
    serversOf,
    auditedCalls,
    settleControl,
} from "../test/index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { AccessContext, Caller, none, principal, relation } from "@destack/access";
import { Scope, RequestId } from "@destack/sync";
import { asc, defineDatabase, now } from "@destack/db";
import { ControlLoop } from "@destack/db/database";
import { Failure } from "@destack/error";
import { schema, present, type Identifier } from "@destack/schema";
import { defineObject, field, tablesOf, controlled, type ObjectType } from "../index.ts";
import type { ControlledRecord } from "./status.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { defineServer } from "../server/index.ts";
import { testLocal } from "../test/server.ts";
import { Package } from "../declare/package.ts";

/** The space with the reminders. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000003");

/** Reminders the space sends once due, a batch per topic. */
const reminder = defineObject(
    {
        name: "reminder",
        plural: "reminders",
        title: t`${plural(argument("count"), { one: "reminder", other: "reminders" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            topic: field.string(),
            dueAt: field.time(),
            sentAt: field.time().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner"), notify: none() },
        },
    },
    (method) => ({
        create: method.create({ fields: ["topic", "dueAt"] }),
        send: method.mutation({ title: t`Send`, permission: "notify", visibility: "package" }),
    }),
).implement({
    methods: { send: (call) => call.update({ sentAt: call.now }) },
    controllers: [
        {
            name: "send",
            when: { sentAt: { isNull: true }, dueAt: { lte: now } },
            by: ["topic"],
            // send the due reminders of a topic together
            reconcile: async ({ rows, mutate }) => {
                await mutate(rows.map((row) => reminder.call("send", reminder.target(row))));
            },
        },
    ],
});

/** The gates' passes, which a test resets before it holds one. */
const passes = {
    /** The outcomes each pass read, in order. */
    outcomes: new Array<string>(),
    /** Resolved once a pass holds a gate. */
    entered: Promise.withResolvers<void>(),
    /** Resolved to end the held pass. */
    released: Promise.withResolvers<void>(),
};

/** Gates whose controller fails as their outcome field says, until it opens them. */
const gate = defineObject(
    {
        name: "gate",
        plural: "gates",
        title: t`${plural(argument("count"), { one: "gate", other: "gates" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            outcome: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [controlled({ conditions: { synced: { controller: "sync", title: t`Synced` } } })],
    },
    (method) => ({
        create: method.create({ fields: ["outcome"] }),
        update: method.update({ fields: ["outcome"] }),
    }),
).implement({
    controllers: [
        {
            name: "sync",
            when: { deletedAt: { isNull: true } },
            // end each pass as its outcome says
            reconcile: async ({ rows, signal, store, observe }) => {
                for (const row of rows) {
                    passes.outcomes.push(row.outcome);
                    if (row.outcome === "held") {
                        passes.entered.resolve();
                        signal.addEventListener("abort", () =>
                            passes.released.reject(signal.reason),
                        );
                        await passes.released.promise;
                    } else if (row.outcome === "refused") {
                        throw Failure.error({
                            code: "FORBIDDEN",
                            reason: "PERMISSION_DENIED",
                            domain: "@destack/access",
                            message:
                                "permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
                        });
                    } else if (row.outcome === "unavailable") {
                        throw Failure.error(
                            Failure.http("SERVICE_UNAVAILABLE", "service unavailable"),
                        );
                    } else if (row.outcome === "closed") {
                        const { id: packageId } = import.meta.destack.package;
                        await observe(store.requireType({ packageId, type: "gate" }), row, {
                            decision: { status: "false", reason: "Closed", message: "until noon" },
                        });
                    } else if (row.outcome === "malformed") {
                        schema.object({ protocol: schema.object({}) }).parse({});
                    }
                }
            },
        },
    ],
});

/** Latches whose projection fails as their outcome field says. */
const latch = defineObject(
    {
        name: "latch",
        plural: "latches",
        title: t`${plural(argument("count"), { one: "latch", other: "latches" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            outcome: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            controlled({ conditions: { derived: { controller: "derive", title: t`Derived` } } }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["outcome"] }),
        update: method.update({ fields: ["outcome"] }),
    }),
).implement({
    controllers: [
        {
            name: "derive",
            reads: [],
            // refuse a latch whose outcome says so
            reconcile: async ({ rows }) => {
                if (rows.some((row) => row.outcome === "refused")) {
                    throw Failure.error({
                        code: "FORBIDDEN",
                        reason: "PERMISSION_DENIED",
                        domain: "@destack/access",
                        message:
                            "permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
                    });
                }
            },
        },
    ],
});

/** Switches a lever's projection reports on, which no controller of their own reconciles. */
const toggle = defineObject(
    {
        name: "toggle",
        plural: "toggles",
        title: t`${plural(argument("count"), { one: "toggle", other: "toggles" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            controlled({ conditions: { derived: { controller: "derive", title: t`Derived` } } }),
        ],
    },
    (method) => ({ create: method.create({ fields: [] }) }),
);

/** Levers whose projection fails as their outcome says, reporting Synced on their toggle. */
const lever = defineObject(
    {
        name: "lever",
        plural: "levers",
        title: t`${plural(argument("count"), { one: "lever", other: "levers" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            toggle: field.reference(() => toggle),
            outcome: field.string(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["toggle", "outcome"] }),
        update: method.update({ fields: ["outcome"] }),
    }),
).implement({
    controllers: [
        {
            name: "derive",
            reads: [],
            reports: { object: toggle, identifiers: (rows) => rows.map((row) => row.toggle.id) },
            // refuse a lever whose outcome says so
            reconcile: async ({ rows }) => {
                if (rows.some((row) => row.outcome === "refused")) {
                    throw Failure.error({
                        code: "FORBIDDEN",
                        reason: "PERMISSION_DENIED",
                        domain: "@destack/access",
                        message:
                            "permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
                    });
                }
            },
        },
    ],
});

/** The database with the reminders, their access and the journal. */
const reminderDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [
            objectPackage,
            { objects: { reminder, gate, latch, toggle, lever }, tables: [] },
        ],
        follows: [],
        tables: [],
    }),
});

test("reconcile due objects by key", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([reminder]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: reminder.package },
    });

    // insert two due reminders about tea, one later about tea, and one due about lunch
    const context = userContext(users.frank, spaceId, { environment: world });
    const start = world.clock.now();
    const create = async (topic: string, dueAt: number) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [reminder.call("create", { spaceId, topic, dueAt })],
            })
            .then(([written]) => written);
    await create("tea", start - 1000);
    await create("tea", start - 500);
    await create("tea", start + 60_000);
    await create("lunch", start - 1000);

    // send the due ones by topic, then the later one at its time
    const sent = async () =>
        (
            await database
                .select({ topic: reminder.table.topic, sentAt: reminder.table.sentAt })
                .from(reminder.table)
                .orderBy(asc(reminder.table.dueAt), asc(reminder.table.topic))
        ).map((row) => [row.topic, row.sentAt === null ? null : row.sentAt - start]);
    const sends = async () =>
        (await auditedCalls(database)).filter((call) => call.method === "reminder.send").length;
    await settleControl(store);
    const first = [await sent(), await sends()];
    await simulation.jump(start + 60_000);
    await settleControl(store);
    expect([first, await sent()]).toEqual([
        [
            [
                ["lunch", 0],
                ["tea", 0],
                ["tea", 0],
                ["tea", null],
            ],
            3,
        ],
        [
            ["lunch", 0],
            ["tea", 0],
            ["tea", 0],
            ["tea", 60_000],
        ],
    ]);
});

test("reconcile on gate change", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // keep every reminder pending, and wake the reminder a changed gate names
    const reconciled: string[] = [];
    const watched = reminder.implement({
        controllers: [
            {
                name: "send",
                when: { sentAt: { isNull: true } },
                reads: [
                    {
                        table: gate.table,
                        fields: ["outcome"],
                        on: { topic: "outcome" },
                    },
                ],
                reconcile: async ({ rows }) => {
                    reconciled.push(...rows.map((row) => row.topic));
                },
            },
        ],
    });
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([watched, gate]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: reminder.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    const mutate = (calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        store.mutate(userContext(users.frank, spaceId, { environment: world }).access(), {
            id: RequestId.create(world),
            calls,
        });

    // reconcile both reminders at their creation
    await mutate([
        reminder.call("create", { spaceId, topic: "tea", dueAt: 1 }),
        reminder.call("create", { spaceId, topic: "cake", dueAt: 1 }),
    ]);
    await loop.idle();
    const created = new Set(reconciled.splice(0));

    // reconcile tea again for the gate naming it
    await mutate([gate.call("create", { spaceId, outcome: "tea" })]);
    await loop.idle();
    expect([[...created].toSorted(), [...new Set(reconciled)]]).toEqual([["cake", "tea"], ["tea"]]);
});

test("wake on another type's conditions, refuse its own", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // wake the reminder a gate names once the gate's conditions change, as an owner waits on what it owns
    const reconciled: string[] = [];
    const watching = reminder.implement({
        controllers: [
            {
                name: "send",
                when: { sentAt: { isNull: true } },
                reads: [
                    {
                        table: gate.table,
                        fields: ["conditions"],
                        on: { topic: "outcome" },
                        isObserving: true,
                    },
                ],
                reconcile: async ({ rows }) => {
                    reconciled.push(...rows.map((row) => row.topic));
                },
            },
        ],
    });
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const open = async (servers: readonly ObjectType[]) =>
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf(servers),
            callKey: testCallKey,
            events: await testEvents(database, world),
            origin: { package: reminder.package },
        });

    // refuse a gate controller watching the gates' own conditions
    const selfWatching = gate.implement({
        controllers: [
            {
                name: "sync",
                when: { deletedAt: { isNull: true } },
                reads: [{ table: gate.table, fields: ["conditions"], on: { id: "id" } }],
                reconcile: async () => {},
            },
        ],
    });
    const refused = await refusal(open([reminder, selfWatching]));

    // create a gate naming tea, then decide its condition alone
    const store = await open([watching, gate]);
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    await store.mutate(access, {
        id: RequestId.create(world),
        calls: [
            reminder.call("create", { spaceId, topic: "tea", dueAt: 1 }),
            reminder.call("create", { spaceId, topic: "cake", dueAt: 1 }),
            gate.call("create", { spaceId, outcome: "tea" }),
        ],
    });
    await loop.idle();
    reconciled.splice(0);
    const [row] = await database.select().from(gate.table);
    const decided = present(row, "the gate");
    await store.mutate(store.as(gate, world.clock.now()), {
        id: RequestId.create(world),
        calls: [
            gate.call("observe", {
                ...gate.target(decided),
                observedGeneration: decided.generation,
                condition: "check",
                decision: { status: "false", reason: "Closed", message: "" },
            }),
        ],
    });
    await loop.idle();

    // wake only tea for the decision, and refuse the own watch
    expect([[...new Set(reconciled)], refused]).toEqual([
        ["tea"],
        [
            "BAD_REQUEST",
            "WATCH_INVALID",
            "watch of 'gate' is invalid: it reads 'conditions', its own report",
        ],
    ]);
});

test("run controller calls as the space", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([reminder]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: reminder.package },
    });

    // send a due reminder of frank through the controller
    const due = await store
        .mutate(userContext(users.frank, spaceId, { environment: world }).access(), {
            id: RequestId.create(world),
            calls: [
                reminder.call("create", { spaceId, topic: "tea", dueAt: world.clock.now() - 1000 }),
            ],
        })
        .then(([written]) => written);
    await settleControl(store);
    const sends = (await auditedCalls(database)).filter((call) => call.method === "reminder.send");
    // refuse the send to its owner, who reads it, and conceal it from another user
    const [row] = await database.select().from(reminder.table);
    const send = (as: Identifier<"user">) =>
        refusal(
            store.mutate(
                AccessContext.of(
                    Caller.of(principal.user.reference(Scope.universe.id, as)),
                    world.clock.now(),
                ),
                {
                    id: RequestId.create(world),
                    calls: [reminder.call("send", reminder.target(present(row, "the reminder")))],
                },
            ),
        );

    // record the send as the space and the controller, and refuse both users
    expect([
        sends.map((call) => [call.execution.context.caller, call.execution.context.component]),
        await send(users.frank),
        await send(users.grace),
    ]).toEqual([
        [[{ subject: spacePrincipal(spaceId) }, "reminder"]],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'reminder.notify' is forbidden: user 'universe/${users.frank}' cannot notify reminder '${spaceId}/${due.id}'`,
        ],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `reminder '${due.id}' not found`],
    ]);
});

test("record lasting reconcile failures", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([gate]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: gate.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // create a refused gate and an unavailable one, each failing its reconcile
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const create = async (outcome: string) =>
        store
            .mutate(access, {
                id: RequestId.create(world),
                calls: [gate.call("create", { spaceId, outcome })],
            })
            .then(([written]) => written);
    const refused = await create("refused");
    await create("unavailable");
    await create("closed");
    await loop.idle();
    const state = async () =>
        Object.fromEntries(
            (await database.select().from(gate.table).orderBy(asc(gate.table.outcome))).map(
                (row) => [row.outcome, reported(row, "synced")],
            ),
        );
    const recorded = await state();

    // open the refused gate, which its next reconcile syncs
    await store.mutate(access, {
        id: RequestId.create(world),
        calls: [gate.call("update", { ...gate.target(refused), outcome: "open" })],
    });
    await loop.idle();

    // record the refusal and the controller's own decision, and sync the opened gate
    expect({ recorded, synced: await state() }).toEqual({
        recorded: {
            closed: [1, "false", "Closed", "until noon"],
            refused: [
                1,
                "false",
                "PERMISSION_DENIED",
                "@destack/access PERMISSION_DENIED: permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
            ],
            unavailable: null,
        },
        synced: {
            closed: [1, "false", "Closed", "until noon"],
            open: [2, "true", "Synced", ""],
            unavailable: null,
        },
    });
});

test("trace each pass with its type and controller", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([gate]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: gate.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // create a gate whose reconcile fails a parse
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const [malformed] = await store.mutate(access, {
        id: RequestId.create(world),
        calls: [gate.call("create", { spaceId, outcome: "malformed" })],
    });
    await loop.idle();

    // read the pass's span and the exception the loop captured
    const { spans, logs } = simulation.telemetry;
    const pass = present(
        spans.find((span) => span.name === "destack.object.reconcile"),
        "the gate's pass",
    );
    const captured = present(
        logs.find((record) => record.eventName === "exception"),
        "the captured exception",
    );
    worldTelemetry(world).take();

    // trace the pass with the gate's type, controller and key, and capture its parse issues with its key
    const key = JSON.stringify({ id: present(malformed, "the gate").id });
    expect({
        pass: [
            {
                "destack.object.type": pass.attributes["destack.object.type"],
                "destack.controller.name": pass.attributes["destack.controller.name"],
                "destack.key": pass.attributes["destack.key"],
            },
            pass.status.message,
        ],
        captured: {
            "exception.type": captured.attributes["exception.type"],
            "error.type": captured.attributes["error.type"],
            "destack.exception.issues": captured.attributes["destack.exception.issues"],
            "destack.key": captured.attributes["destack.key"],
        },
    }).toEqual({
        pass: [
            {
                "destack.object.type": "gate",
                "destack.controller.name": "sync",
                "destack.key": key,
            },
            captured.attributes["exception.message"],
        ],
        captured: {
            "exception.type": "ZodError",
            "error.type": "ZodError",
            "destack.exception.issues": ["protocol: invalid_type"],
            "destack.key": key,
        },
    });
});

test("reconcile changes during a pass", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([gate]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: gate.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // create a held gate, and open it while its first pass waits
    passes.outcomes = [];
    passes.entered = Promise.withResolvers();
    passes.released = Promise.withResolvers();
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const [held] = await store.mutate(access, {
        id: RequestId.create(world),
        calls: [gate.call("create", { spaceId, outcome: "held" })],
    });
    await passes.entered.promise;
    await store.mutate(access, {
        id: RequestId.create(world),
        calls: [
            gate.call("update", {
                ...gate.target(present(held, "the held gate")),
                outcome: "open",
            }),
        ],
    });
    passes.released.resolve();
    await loop.idle();

    // pass the opened gate once more, and sync it at its second generation only then
    const rows = await database.select().from(gate.table);
    expect({
        outcomes: passes.outcomes,
        gates: rows.map((row) => [row.outcome, row.generation, reported(row, "synced")]),
        reported: worldTelemetry(world).exceptions(),
    }).toEqual({
        outcomes: ["held", "open"],
        gates: [["open", 2, [2, "true", "Synced", ""]]],
        reported: [],
    });
});

test("record lasting projection failures", async () => {
    // run in a world of its own, its latches projected by a running loop
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([latch]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: latch.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // create a refused latch, then open it
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const [created] = await store.mutate(access, {
        id: RequestId.create(world),
        calls: [latch.call("create", { spaceId, outcome: "refused" })],
    });
    await loop.idle();
    const state = async () => {
        const [row] = await database.select().from(latch.table);

        return reported(present(row, "the latch"), "derived");
    };
    const refused = await state();
    await store.mutate(access, {
        id: RequestId.create(world),
        calls: [
            latch.call("update", {
                ...latch.target(present(created, "the latch")),
                outcome: "open",
            }),
        ],
    });
    await loop.idle();

    // record the refusal on the latch, then sync it at its next generation
    expect({ refused, opened: await state() }).toEqual({
        refused: [
            1,
            "false",
            "PERMISSION_DENIED",
            "@destack/access PERMISSION_DENIED: permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
        ],
        opened: [2, "true", "Synced", ""],
    });
});

test("report projections on the object", async () => {
    // run in a world of its own, its levers projected by a running loop
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([toggle, lever]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: lever.package },
    });
    const loop = new ControlLoop(database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // create a toggle and a refused lever on it, then open the lever
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const [created] = await store.mutate(access, {
        id: RequestId.create(world),
        calls: [toggle.call("create", { spaceId })],
    });
    const toggleId = present(created, "the toggle").id;
    const [pulled] = await store.mutate(access, {
        id: RequestId.create(world),
        calls: [
            lever.call("create", {
                spaceId,
                toggle: toggle.reference(spaceId, toggleId),
                outcome: "refused",
            }),
        ],
    });
    await loop.idle();
    const state = async () => {
        const [row] = await database.select().from(toggle.table);

        return reported(present(row, "the toggle"), "derived");
    };
    const refused = await state();
    await store.mutate(access, {
        id: RequestId.create(world),
        calls: [
            lever.call("update", {
                ...lever.target(present(pulled, "the lever")),
                outcome: "open",
            }),
        ],
    });
    await loop.idle();

    // record the refusal on the toggle at its generation, then sync it there
    expect({ refused, opened: await state() }).toEqual({
        refused: [
            1,
            "false",
            "PERMISSION_DENIED",
            "@destack/access PERMISSION_DENIED: permission 'node.bind' is forbidden: user 'universe/user-1' cannot bind node 'space-1/node-1'",
        ],
        opened: [1, "true", "Synced", ""],
    });
});

test("project on start and change", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // project each reminder again as it changes, or as a gate naming its topic changes
    const projected: string[] = [];
    const projectedReminder = reminder.implement({
        controllers: [
            {
                name: "derive",
                reads: [
                    {
                        table: gate.table,
                        fields: ["outcome"],
                        path: [
                            {
                                table: reminder.table,
                                cardinality: "many",
                                on: { kind: "key", column: "topic", parent: "outcome" },
                            },
                        ],
                    },
                ],
                reconcile: async ({ rows }) => {
                    projected.push(...rows.map((row) => row.topic));
                },
            },
        ],
    });
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const options = {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([projectedReminder, gate]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: reminder.package },
    };
    const scope = space.reference(Scope.universe.id, spaceId);
    const store = await ObjectStore.memory(scope, options);
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const later = world.clock.now() + 86_400_000;
    const mutate = (calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        store.mutate(access, { id: RequestId.create(world), calls });

    // project the existing reminder at the first start, due a day later so the type's controller leaves it
    await mutate([reminder.call("create", { spaceId, topic: "tea", dueAt: later })]);
    await settleControl(store);
    const first = projected.splice(0);

    // project a created reminder, then the reminder a gate's topic names, across restarts
    await mutate([reminder.call("create", { spaceId, topic: "cake", dueAt: later })]);
    await settleControl(store);
    const created = projected.splice(0);
    await mutate([gate.call("create", { spaceId, outcome: "tea" })]);
    await settleControl(store);
    const watched = projected.splice(0);
    await settleControl(store);
    const unchanged = projected.splice(0);

    // project every reminder again in a process configured otherwise
    const configured = await ObjectStore.memory(scope, { ...options, configuration: "other" });
    await settleControl(configured);
    const reconfigured = projected.splice(0).toSorted();
    expect({ first, created, watched, unchanged, reconfigured }).toEqual({
        first: ["tea"],
        created: ["cake"],
        watched: ["tea"],
        unchanged: [],
        reconfigured: ["cake", "tea"],
    });
});

test("reconcile the changed rows alone after an update of the package", async () => {
    // reconcile each changed reminder once, whatever the package's version
    const world = testSimulation().environment("test");
    const reconciled: string[] = [];
    const changedReminder = reminder.implement({
        controllers: [
            {
                name: "derive",
                keys: "changed",
                reconcile: async ({ rows }) => {
                    reconciled.push(...rows.map((row) => row.topic));
                },
            },
        ],
    });
    const storage = await TestDatabase.create(reminderDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const events = await testEvents(database, world);
    const types = [changedReminder, gate];
    const served = (version: string) =>
        Package.of({ ...reminder.package, version }, { objects: types });
    const open = (version: string) =>
        ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: [testLocal(defineServer(served(version), { types }))],
            callKey: testCallKey,
            events,
            origin: { package: { ...reminder.package, version } },
        });
    const access = userContext(users.frank, spaceId, { environment: world }).access();
    const create = async (store: ObjectStore, topic: string) =>
        await store.mutate(access, {
            id: RequestId.create(world),
            calls: [
                reminder.call("create", { spaceId, topic, dueAt: world.clock.now() + 86_400_000 }),
            ],
        });

    // reconcile the reminder of the first version, none at the next, then the one created there
    const store = await open("2026.9.0");
    await create(store, "tea");
    await settleControl(store);
    const first = reconciled.splice(0);
    const updated = await open("2026.10.0");
    await settleControl(updated);
    const unchanged = reconciled.splice(0);
    await create(updated, "cake");
    await settleControl(updated);
    expect({ first, unchanged, created: reconciled }).toEqual({
        first: ["tea"],
        unchanged: [],
        created: ["cake"],
    });
});

test("release an implemented type", async () => {
    // implement a type with a controller that refers to a space
    const reference = (() => {
        const closed = { scope: "closed" };
        const implemented = reminder.implement({
            controllers: [
                {
                    name: "observe",
                    reconcile: async () => {
                        void closed;
                    },
                },
            ],
        });

        // build every shared value through the implementation
        void implemented.fields;
        void implemented.guards;
        void implemented.schema;
        void implemented.callable;
        void implemented.procedures;
        void implemented.mapping;
        void implemented.describeMethods();

        return new WeakRef(closed);
    })();

    // collect it in a later task, as a read of the reference retains it for one
    const read = () => {
        fullGC();

        return reference.deref();
    };
    await expect.poll(read).toBeUndefined();
});

/** Read a record's condition as generation, status, reason and message, null before the first. */
function reported(row: ControlledRecord, name: string) {
    const condition = row.conditions[name];

    return condition === undefined
        ? null
        : [condition.observedGeneration, condition.status, condition.reason, condition.message];
}
