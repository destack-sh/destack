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
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { connectBunSqlite } from "@destack/db/bun";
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
        title: t`${plural(argument("count"), { one: "Machine", other: "Machines" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            size: field.string(schema.string().min(1)),
            address: field.string().optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner"), provision: none() },
        },
        traits: [controlled()],
    },
    (method) => ({
        create: method.create("write", { fields: ["size"] }),
        provision: method.create("provision", { visibility: "package" }),
        update: method.update("write", { fields: ["size"] }),
        resize: method.mutation({
            title: t`Resize`,
            permission: "write",
            prepared: schema.string(),
        }),
        delete: method.delete("write"),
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
        database: storage.database,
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

    // observe it twice, the later reason replacing the earlier
    const ready = { reason: "Provisioning", message: "" } as const;
    await store.mutate(await at(2_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("observe", {
                ...machine.target(created),
                observedGeneration: 1,
                condition: "reconcile",
                ...ready,
            }),
        ],
    });
    await store.mutate(await at(3_000), {
        id: RequestId.create(world),
        calls: [
            machine.call("observe", {
                ...machine.target(present(await read(), "the machine")),
                observedGeneration: 1,
                condition: "reconcile",
                ...ready,
                message: "waiting for capacity",
                fields: { address: "10.0.0.1" },
            }),
        ],
    });
    const observed = present(await read(), "the machine");

    // delete it through its controller, requesting and finalizing inside an open transaction
    await store.mutate(await at(4_000), {
        id: RequestId.create(world),
        calls: [machine.call("delete", machine.target(observed))],
    });
    const requested = present(await read(), "the machine");
    const transaction = await Transaction.open(storage.database);
    await store.mutate(
        await at(5_000),
        {
            id: RequestId.create(world),
            calls: [machine.call("finalize", { spaceId, id: created.id })],
        },
        { transaction },
    );
    await transaction.commit();
    const finalized = await read();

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
                condition: "reconcile",
            }),
        ],
    });
    expect(await refusal(moved)).toEqual([
        "MISDIRECTED_REQUEST",
        "SCOPE_MOVED",
        `space '${spaceId}' moved to '${TARGET}'`,
    ]);

    // observations leave the generation, deletion advances it
    expect([
        [created.id, created.generation, created.revision],
        [
            observed.generation,
            observed.revision,
            observed.address,
            [observed.observedGeneration, observed.reason, observed.message],
        ],
        [requested.generation, requested.revision, requested.deletedAt],
        finalized,
    ]).toEqual([
        [MACHINE, 1, 1],
        [1, 3, "10.0.0.1", [1, "Provisioning", "waiting for capacity"]],
        [2, 4, 4_000],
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
        database: storage.database,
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

test("keep newer reasons", async () => {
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
        database: storage.database,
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
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 2,
            condition: "reconcile",
            isSynced: true,
        }),
    );

    // observe it again as a pass that read its first generation
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "reconcile",
            reason: "ReconcileError",
            message: "stale",
        }),
    );

    // keep the reason and the synced generation of the later observation
    const [row] = await storage.database.select().from(machine.table);
    expect([row?.generation, row?.syncedGeneration, row?.observedGeneration, row?.reason]).toEqual([
        2,
        2,
        2,
        null,
    ]);
});

test("keep each reporter's reason", async () => {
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
        database: storage.database,
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 1_000);
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        await store.mutate(access, { id: RequestId.create(world), calls });
    const target = machine.target({ scope: spaceId, id: MACHINE });

    // provision a machine, then fail it as one reporter while another syncs it
    await call(
        machine.call("provision", {
            ...target,
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "limit",
            reason: "Cancelled",
            message: "the move was cancelled",
        }),
    );
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "place",
            isSynced: true,
        }),
    );
    const [failed] = await storage.database.select().from(machine.table);

    // clear the reason once its own reporter clears it
    await call(
        machine.call("observe", {
            ...target,
            observedGeneration: 1,
            condition: "limit",
            reason: null,
        }),
    );
    const [cleared] = await storage.database.select().from(machine.table);

    // keep the failure across the other reporter's sync, and clear it only from its reporter
    expect({
        failed: [failed?.reason, failed?.syncedGeneration, failed?.conditions],
        cleared: [cleared?.reason, cleared?.conditions],
    }).toEqual({
        failed: [
            "Cancelled",
            1,
            {
                limit: {
                    reason: "Cancelled",
                    message: "the move was cancelled",
                    observedGeneration: 1,
                },
                place: { reason: null, message: "", observedGeneration: 1 },
            },
        ],
        cleared: [
            null,
            {
                limit: { reason: null, message: "", observedGeneration: 1 },
                place: { reason: null, message: "", observedGeneration: 1 },
            },
        ],
    });
});

test("refuse unknown observed fields", async () => {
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
        database: storage.database,
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: machine.package },
        environment: world,
    });
    const access = AccessContext.of(Caller.of(spacePrincipal(spaceId)), 1_000);
    const call = async (...calls: Parameters<typeof store.mutate>[1]["calls"]) =>
        await store.mutate(access, { id: RequestId.create(world), calls });
    const target = machine.target({ scope: spaceId, id: MACHINE });

    // provision a machine, then observe it with a field it has and one it lacks
    await call(
        machine.call("provision", {
            ...target,
            owner: principal.user.reference(Scope.universe.id, users.frank),
            size: "small",
        }),
    );
    const refused = await refusal(
        call(
            machine.call("observe", {
                ...target,
                observedGeneration: 1,
                condition: "reconcile",
                fields: { address: "10.0.0.1", icon: "cpu" },
            }),
        ),
    );

    // refuse the observation whole, writing neither field
    const [row] = await storage.database.select().from(machine.table);
    expect([refused, row?.address]).toEqual([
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
        database: storage.database,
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
        title: t`${plural(argument("count"), { one: "Contact", other: "Contacts" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            represents: principal.contact,
            permissions: { read: none(), write: none() },
        },
        traits: [controlled()],
    },
    (method) => ({ create: method.create("write") }),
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
        database: storage.database,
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
                isSynced: true,
            }),
        );
    await observe(first);
    const refused = await refusal(observe(second));
    const [observed] = await storage.database
        .select()
        .from(agent.table)
        .where(eq(agent.table.id, schema.identifier("contact").parse(first)));

    expect({ observed: observed?.observedGeneration, refused }).toEqual({
        observed: 1,
        refused: ["NOT_FOUND", "NOT_FOUND", `contact '${first}' not found`],
    });
});

test("control local objects", async () => {
    // store a device's lamps locally, controlled like durable objects
    const lamp = defineObject(
        {
            name: "lamp",
            plural: "lamps",
            title: t`${plural(argument("count"), { one: "Lamp", other: "Lamps" })}`,
            scope: device,
            storage: "local",
            fields: { color: field.string(schema.string().min(1)) },
            access: {
                permissions: { write: none() },
            },
            traits: [controlled()],
        },
        (method) => ({
            create: method.create("write", { fields: ["color"] }),
            update: method.update("write", { fields: ["color"] }),
            delete: method.delete("write"),
        }),
    );
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const owner = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", environment),
    );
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
            : { generation: row.generation, synced: row.syncedGeneration };
    };

    // create a lamp, observe it ready, change it, then delete and finalize it
    const created = await client.lamp.create({ color: "red" }).predicted;
    await client.lamp.observe({
        id: created.id,
        observedGeneration: 1,
        condition: "reconcile",
        isSynced: true,
    });
    const observed = await read(created.id);
    await client.lamp.update({ id: created.id, color: "blue" });
    const changed = await read(created.id);
    await client.lamp.delete({ id: created.id });
    const deleting = await read(created.id);
    await client.lamp.finalize({ id: created.id });

    // expect the observation at generation 1, the change and the deletion each advancing it, and no row once finalized
    expect({ observed, changed, deleting, finalized: await read(created.id) }).toEqual({
        observed: { generation: 1, synced: 1 },
        changed: { generation: 2, synced: 1 },
        deleting: { generation: 3, synced: 1 },
        finalized: undefined,
    });
});
