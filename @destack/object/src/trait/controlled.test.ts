import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { Scope, RequestId } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { AccessContext, Caller, none, principal, relation } from "@destack/access";
import { defineDatabase, eq } from "@destack/db";
import { Transaction } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { Identifier, present, schema } from "@destack/schema";
import { defineObject, device, field, tablesOf, controlled } from "../index.ts";
import { Controlled } from "./controlled.ts";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { testCallKey } from "@destack/object/test";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space with the machines. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000031");

/** The machine the system provisions under the identifier it chose. */
const MACHINE = "machine-01996ab0-0000-7000-8000-000000000041";

/** The machine the space moves to. */
const TARGET = "machine-01996ab0-0000-7000-8000-000000000042";

/** Machines a controller provisions. */
const machine = defineObject(
    {
        name: "machine",
        plural: "machines",
        title: t`${plural(argument("count"), { one: "machine", other: "machines" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            size: field.string(schema.string().min(1)),
            address: field.string().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner"), provision: none() },
        },
        traits: [
            controlled({
                conditions: {
                    scheduled: { controller: "place", title: t`Location` },
                    admitted: { controller: "limit", title: t`Limits` },
                },
                finalizers: ["place", "limit"],
            }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["size"] }),
        provision: method.create({ permission: "provision", visibility: "package" }),
        update: method.update({ fields: ["size"] }),
        resize: method.mutation({
            title: t`Resize`,
            permission: "write",
            prepared: schema.string(),
        }),
        delete: method.delete(),
    }),
);

/** The database with the machines, their access and the journal. */
const machineDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { machine }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("observe and finalize", async () => {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: machine.package,
        },
        environment: world,
    });
    const at = async (time: number) => {
        await simulation.jump(time);

        return AccessContext.of(Caller.of(spacePrincipal(spaceId)), time);
    };
    const read = async () => {
        const [row] = await storage.database.select().from(machine.table);

        return row;
    };

    // create a machine as the system on behalf of its owner
    await store.mutate(await at(1_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("provision", {
                ...machine.target({ scope: spaceId, id: MACHINE }),
                owner: principal.user.reference(Scope.universe.id, users.frank),
                size: "small",
            }),
        ],
    });
    const created = present(await read(), "the machine");

    // observe it twice, the later message replacing the earlier at the same status and reason
    const provisioning = { status: "unknown", reason: "Provisioning", message: "" } as const;
    await store.mutate(await at(2_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("observe", {
                ...machine.target(created),
                observedGeneration: 1,
                condition: "scheduled",
                decision: provisioning,
            }),
        ],
    });
    await store.mutate(await at(3_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("observe", {
                ...machine.target(present(await read(), "the machine")),
                observedGeneration: 1,
                condition: "scheduled",
                decision: { ...provisioning, message: "waiting for capacity" },
                fields: { address: "10.0.0.1" },
            }),
        ],
    });
    const observed = present(await read(), "the machine");

    // delete it, then release it as one finalizer inside an open transaction and as the other
    await store.mutate(await at(4_000), {
        id: RequestId.create(world),
        calls: [machine.call("delete", machine.target(observed))],
    });
    const requested = present(await read(), "the machine");
    const finalize = async (finalizer: string, time: number) => {
        const transaction = await Transaction.open(storage.database);
        await store.mutate(
            await at(time),
            {
                id: RequestId.create(world),
                calls: [machine.call("finalize", { spaceId, id: created.id, finalizer })],
            },
            { transaction },
        );
        await transaction.commit();

        return await read();
    };
    const released = present(await finalize("place", 5_000), "the released machine");
    const finalized = await finalize("limit", 5_500);

    // refuse system work once the space moves to another machine
    await store.mutate(await at(6_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("provision", {
                ...machine.in(spaceId),
                owner: principal.user.reference(Scope.universe.id, users.frank),
                size: "large",
            }),
        ],
    });
    await storage.database.commit((fencing) => Scope.fence(fencing, spaceId, TARGET, 7_000));
    const moved = store.mutate(await at(8_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("observe", {
                ...machine.target(present(await read(), "the machine")),
                observedGeneration: 1,
                condition: "scheduled",
            }),
        ],
    });
    expect(await refusal(moved)).toEqual([
        "MISDIRECTED_REQUEST",
        "SCOPE_MOVED",
        `space '${spaceId}' moved to '${TARGET}'`,
    ]);

    // conditions leave the generation and keep when the decision changed, deletion advances it
    expect([
        [created.id, created.generation, created.revision],
        [observed.generation, observed.revision, observed.address, observed.conditions],
        [requested.generation, requested.revision, requested.deletedAt],
        released.released,
        finalized,
    ]).toEqual([
        [MACHINE, 1, 1],
        [
            1,
            3,
            "10.0.0.1",
            {
                scheduled: {
                    ...provisioning,
                    message: "waiting for capacity",
                    observedGeneration: 1,
                    changedAt: 2_000,
                },
            },
        ],
        [2, 4, 4_000],
        ["place"],
        undefined,
    ]);
});

test("refuse prepared work whose spec changed", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // resize at the provider, letting a caller move the spec meanwhile
    let moving: (() => Promise<unknown>) | undefined;
    const served = machine.implement({
        methods: {
            resize: {
                prepare: async (context) => {
                    await moving?.();

                    return `resized ${context.target.size}`;
                },
                handle: async (context) => context.update({ address: context.prepared }),
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([served]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 0);
    const call = (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        store.mutate(access, { id: RequestId.create(world), calls });
    const read = async () =>
        present((await storage.database.select().from(machine.table))[0], "the machine");
    const spec = async () => {
        const { generation, size, address } = await read();

        return { generation, size, address };
    };
    await call(
        machine.call("provision", {
            ...machine.target({ scope: spaceId, id: MACHINE }),
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );

    // refuse the resize once the size moved while it prepared
    moving = async () =>
        call(machine.call("update", { ...machine.target(await read()), size: "large" }));
    expect(await refusal(call(machine.call("resize", machine.target(await read()))))).toEqual([
        "CONFLICT",
        "GENERATION_CONFLICT",
        "cannot 'resize' machine: its spec changed while it prepared",
    ]);
    expect(await spec()).toEqual({ generation: 2, size: "large", address: null });

    // take it at a spec that holds still, its own write advancing the generation
    moving = undefined;
    await call(machine.call("resize", machine.target(await read())));
    expect(await spec()).toEqual({ generation: 3, size: "large", address: "resized large" });
});

test("keep newer conditions", async () => {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 1_000);
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        await store.mutate(access, { id: RequestId.create(world), calls });
    const target = machine.target({ scope: spaceId, id: MACHINE });

    // provision a machine, resize it to its second generation, and observe it synced there
    await call(
        machine.call("provision", {
            ...target,
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );
    await call(machine.call("update", { ...target, size: "large" }));
    const synced = { status: "true", reason: "Synced", message: "" } as const;
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 2,
            condition: "scheduled",
            decision: synced,
        }),
    );

    // observe it again as a pass that read its first generation
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "scheduled",
            decision: { status: "false", reason: "ReconcileError", message: "stale" },
        }),
    );

    // keep the condition of the later generation
    const [row] = await storage.database.select().from(machine.table);
    expect([row?.generation, row?.conditions]).toEqual([
        2,
        { scheduled: { ...synced, observedGeneration: 2, changedAt: 0 } },
    ]);
});

test("decide progress from each condition", async () => {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 1_000);
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        await store.mutate(access, { id: RequestId.create(world), calls });
    const target = machine.target({ scope: spaceId, id: MACHINE });

    // provision a machine, then wait on one condition while the other syncs it
    await call(
        machine.call("provision", {
            ...target,
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );
    const read = async () =>
        present((await storage.database.select().from(machine.table))[0], "the machine");
    const unobserved = await read();
    const synced = { status: "true", reason: "Synced", message: "" } as const;
    const cancelled = {
        status: "unknown",
        reason: "Cancelled",
        message: "the move was cancelled",
    } as const;
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "admitted",
            decision: cancelled,
        }),
    );
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "scheduled",
            decision: synced,
        }),
    );
    const waiting = await read();

    // sync it as the condition that waited
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "admitted",
            decision: synced,
        }),
    );
    const current = await read();
    const hidden = { ...current, generation: null, conditions: null };

    // wait on the conditions yet to observe, then on the one waiting across the other's sync, then end
    expect({
        unobserved: [machine.progress(unobserved), machine.cause(unobserved)],
        waiting: [machine.progress(waiting), machine.cause(waiting)],
        current: [machine.progress(current), machine.cause(current), current.conditions],
        hidden: machine.progress(hidden),
    }).toEqual({
        unobserved: ["waiting", { name: "scheduled", progress: "waiting", condition: null }],
        waiting: [
            "waiting",
            {
                name: "admitted",
                progress: "waiting",
                condition: { ...cancelled, ...observedAtStart },
            },
        ],
        current: [
            "current",
            null,
            {
                admitted: { ...synced, ...observedAtStart },
                scheduled: { ...synced, ...observedAtStart },
            },
        ],
        hidden: null,
    });
    expect(() => machine.cause(hidden)).toThrow(
        new TypeError("'the record's status, hidden from its reader' is missing"),
    );
});

test("record any condition, refuse unknown observed fields", async () => {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 1_000);
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        await store.mutate(access, { id: RequestId.create(world), calls });
    const target = machine.target({ scope: spaceId, id: MACHINE });

    // provision a machine, then observe an undeclared condition and an unknown field
    await call(
        machine.call("provision", {
            ...target,
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );
    const decision = { status: "true", reason: "Synced", message: "" } as const;
    await call(
        machine.call("observe", { ...target, observedGeneration: 1, condition: "build", decision }),
    );
    const refused = await refusal(
        call(
            machine.call("observe", {
                ...target,
                observedGeneration: 1,
                condition: "scheduled",
                fields: { address: "10.0.0.1", icon: "cpu" },
            }),
        ),
    );

    // record the undeclared condition, and refuse the unknown field
    const [row] = await storage.database.select().from(machine.table);
    expect([Object.keys(row?.conditions ?? {}), refused, row?.address]).toEqual([
        ["build"],
        [
            "BAD_REQUEST",
            "OBSERVATION_INVALID",
            "field 'icon' is invalid: must be a field of machine",
        ],
        null,
    ]);
});

test("replay system requests", async () => {
    // run in a world of its own
    const simulation = testSimulation({ start: 0 });
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(machineDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const at = async (time: number) => {
        await simulation.jump(time);

        return AccessContext.of(Caller.of(spacePrincipal(spaceId)), time);
    };

    // provision under a request twice, then with another size under it
    const requestId = await RequestId.derive(1_000, "machine small", world.crypto);
    const provision = async (size: string) =>
        store.mutate(await at(1_000), {
            id: requestId,
            calls: [
                machine.call("provision", {
                    ...machine.in(spaceId),
                    owner: principal.user.reference(Scope.universe.id, users.frank),
                    size,
                }),
            ],
        });
    const [first] = await provision("small");
    const [repeated] = await provision("small");
    const other = await refusal(provision("large"));

    // create one machine, answer the repeat with the recorded one, and refuse the other input
    expect({
        machines: await storage.database.snapshot().read(machine.table).findMany(),
        repeated,
        other,
    }).toEqual({
        machines: [first],
        repeated: first,
        other: [
            "PRECONDITION_FAILED",
            "REQUEST_BLOCKED",
            "cannot record the request: its identifier has already been used",
        ],
    });
});

/** Contacts a controller reconciles, each acting on its row as the contact principal it is. */
const agent = defineObject(
    {
        name: "contact",
        plural: "contacts",
        title: t`${plural(argument("count"), { one: "contact", other: "contacts" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            represents: principal.contact,
            permissions: { read: none(), write: none() },
        },
        traits: [
            controlled({
                conditions: { reconciled: { controller: "reconcile", title: t`Reconciled` } },
            }),
        ],
    },
    (method) => ({ create: method.create() }),
);

test("control one's own row", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create two contacts in the space
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { agent }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([agent]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: agent.package },
        environment: world,
    });
    const mutate = (caller: AccessContext, call: ReturnType<typeof agent.call>) =>
        store.mutate(caller, { id: RequestId.create(world), calls: [call] });
    const create = async (name: string) => {
        const [created] = await mutate(
            AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
            agent.call("create", { spaceId, name }),
        );

        return schema.looseObject({ id: schema.string() }).parse(created).id;
    };
    const [first, second] = [await create("first"), await create("second")];

    // observe the first contact as itself, then as the second, which cannot see it
    const observe = (actor: string) =>
        mutate(
            AccessContext.of(
                Caller.of(principal.contact.reference(spaceId, actor)),
                world.clock.now(),
            ),
            agent.call("observe", {
                spaceId,
                id: first,
                observedGeneration: 1,
                condition: "reconcile",
                decision: { status: "true", reason: "Synced", message: "" },
            }),
        );
    await observe(first);
    const refused = await refusal(observe(second));
    const [observed] = await storage.database
        .select()
        .from(agent.table)
        .where(eq(agent.table.id, schema.identifier("contact").parse(first)));

    expect({ observed: observed?.conditions["reconcile"]?.observedGeneration, refused }).toEqual({
        observed: 1,
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", `contact '${first}' not found`],
    });
});

test("control local objects", async () => {
    // store a device's lamps locally, controlled like durable objects
    const lamp = defineObject(
        {
            name: "lamp",
            plural: "lamps",
            title: t`${plural(argument("count"), { one: "lamp", other: "lamps" })}`,
            scope: device,
            storage: "local",
            fields: { color: field.string(schema.string().min(1)) },
            access: {
                permissions: { write: none() },
            },
            traits: [
                controlled({
                    conditions: { reconciled: { controller: "reconcile", title: t`Reconciled` } },
                    finalizers: ["reconcile"],
                }),
            ],
        },
        (method) => ({
            create: method.create({ fields: ["color"] }),
            update: method.update({ fields: ["color"] }),
            delete: method.delete(),
        }),
    );
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const owner = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", environment),
    );
    await DeviceReplica.migrate(database, owner.id, { lamp });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { lamp },
        scope: owner.id,
        caller: owner,
        device: owner,
        remote: ObjectRemote.local(() => new TypeError("local lamps call no server")),
    });
    onTestFinished(() => client.$close());
    const read = async (id: Identifier<"lamp">) => {
        const row = await client.$collection(lamp).findFirst({ where: { id } });

        return row === undefined
            ? undefined
            : {
                  generation: row.generation,
                  observed: row.conditions["reconcile"]?.observedGeneration,
              };
    };

    // create a lamp, observe it ready, change it, then delete and finalize it
    const created = await client.lamp.create({ color: "red" }).predicted;
    await client.lamp.observe({
        id: created.id,
        observedGeneration: 1,
        condition: "reconcile",
        decision: { status: "true", reason: "Synced", message: "" },
    });
    const observed = await read(created.id);
    await client.lamp.update({ id: created.id, color: "blue" });
    const changed = await read(created.id);
    await client.lamp.delete({ id: created.id });
    const deleting = await read(created.id);
    await client.lamp.finalize({ id: created.id, finalizer: "reconcile" });

    // expect the observation at generation 1, the change and the deletion each advancing it, and no row once finalized
    expect({ observed, changed, deleting, finalized: await read(created.id) }).toEqual({
        observed: { generation: 1, observed: 1 },
        changed: { generation: 2, observed: 1 },
        deleting: { generation: 3, observed: 1 },
        finalized: undefined,
    });
});

/** The generation and change time of conditions made at the start of a world at generation 1. */
const observedAtStart = { observedGeneration: 1, changedAt: 0 };

test("derive a time from a condition", async () => {
    // declare a job whose end has a time
    const job = defineObject({
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: space,
        fields: { endedAt: field.time().optional(), note: field.string().optional() },
        access: { permissions: { read: none() } },
        traits: [
            controlled({
                conditions: {
                    running: {
                        controller: "run",
                        title: t`Run`,
                        reasons: { Ended: t`The job ended.` },
                        times: { Ended: "endedAt" },
                    },
                },
            }),
        ],
    });

    // observe each decision after the one before
    const simulation = testSimulation({ start: 0 });
    const environment = simulation.environment("test");
    const observed = [];
    let conditions: Parameters<typeof Controlled.observeChanges>[1]["conditions"] = {};
    for (const reason of ["Synced", "Ended", "Ended", "Synced"]) {
        await simulation.jump(environment.clock.now() + 1000);
        const status = reason === "Synced" ? "true" : "false";
        const row = Controlled.observeChanges(
            { object: job, environment },
            { id: "job-1", scope: spaceId, generation: 1, conditions },
            {
                observedGeneration: 1,
                condition: "running",
                decision: { status, reason, message: "" },
            },
        );
        conditions = Controlled.status({ generation: 1, ...row })?.conditions ?? {};
        observed.push(row["endedAt"]);
    }
    expect(observed).toEqual([null, 2000, 2000, null]);
});

test("refuse a time without its reason or field", () => {
    expect(() => define({ Lost: "endedAt" }).requireValid()).toThrow(
        "reason 'Lost' of 'job.running' is invalid: must be listed",
    );
    expect(() => define({ Ended: "startedAt" }).requireValid()).toThrow(
        "field 'startedAt' of 'job' is invalid: must be an optional time",
    );
});

/** Declare a job whose reasons have some times. */
function define(times: Readonly<Record<string, string>>) {
    return defineObject({
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: space,
        fields: { endedAt: field.time().optional(), startedAt: field.time() },
        access: { permissions: { read: none() } },
        traits: [
            controlled({
                conditions: {
                    running: {
                        controller: "run",
                        title: t`Run`,
                        reasons: { Ended: t`The job ended.` },
                        times,
                    },
                },
            }),
        ],
    });
}
