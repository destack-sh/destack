import { TestObjectStore, testSimulation, testEvents, serversOf } from "../src/test/index.ts";
import type { Environment } from "@destack/environment";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testCallKey } from "@destack/object/test";
import { reconciliation, TestDatabase } from "@destack/db/test";

import {
    AccessContext,
    Caller,
    none,
    principal,
    accessRelationship,
    Relationship,
} from "@destack/access";
import { defineDatabase, eq, Table } from "@destack/db";
import { PackageId, defineKind } from "@destack/package";
import { Plan, type Provider } from "@destack/resource";
import { unreachablePlan } from "@destack/resource/error";
import { Digest, present, schema } from "@destack/schema";
import { Scope, RequestId, Subject } from "@destack/sync";

import {
    CONSUMER,
    controlled,
    defineObject,
    ObjectController,
    type ObjectType,
    provisioned,
    type Resource,
    tablesOf,
} from "../src/index.ts";
import { DRAINING } from "../src/server/index.ts";
import { claim, serveClaims } from "./fixture/claim.ts";
import { openSpace, space, spacePrincipal } from "../src/test/space.ts";
import objectPackage from "../src/package.ts";
import { argument, plural, t } from "@destack/locale";

/** The space with the boxes and wires. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000051");

/** The host running the boxes its provider provisions. */
const machineId = schema
    .identifier("machine")
    .parse("machine-01996ab0-0000-7000-8000-000000000052");

/** Boxes whose size their consumers require. */
const BoxKind = defineKind({
    name: "box",
    provisioned: {
        spec: schema.object({}),
        state: schema.object({ size: schema.number().int().min(0) }),
    },
});

/** Wires nothing provisions. */
const WireKind = defineKind({ name: "wire", provisioned: { spec: schema.object({}) } });

/** A space's box: a resource of the box kind. */
const box = defineObject({
    name: "box",
    plural: "boxes",
    title: t`${plural(argument("count"), { one: "Box", other: "Boxes" })}`,
    scope: space,
    fields: {},
    traits: [provisioned({ kind: BoxKind })],
});

/** Sockets outside Destack, which the egress reaches at their identifiers. */
const SocketKind = defineKind({
    name: "socket",
    provisioned: { spec: schema.object({}), management: "external" },
});

/** A space's socket: a resource of the external socket kind. */
const socket = defineObject({
    name: "socket",
    plural: "sockets",
    title: t`${plural(argument("count"), { one: "Socket", other: "Sockets" })}`,
    scope: space,
    fields: {},
    traits: [provisioned({ kind: SocketKind })],
});

/** A space's wire: a resource of the wire kind. */
const wire = defineObject({
    name: "wire",
    plural: "wires",
    title: t`${plural(argument("count"), { one: "Wire", other: "Wires" })}`,
    scope: space,
    fields: {},
    traits: [provisioned({ kind: WireKind })],
});

/** What a packer's applied plans leave: each box applied, with the sizes it was applied at. */
const packed: [string, readonly unknown[]][] = [];

/** A space's packer, whose one method reconciles a box inside its own call. */
const packer = defineObject(
    {
        name: "packer",
        plural: "packers",
        title: t`${plural(argument("count"), { one: "Packer", other: "Packers" })}`,
        scope: space,
        fields: {},
        access: { permissions: { read: none(), pack: none() } },
    },
    (method) => ({
        pack: method.mutation({
            title: t`Pack`,
            permission: "pack",
            visibility: "package",
            input: schema.object({ box: schema.identifier("box") }),
        }),
    }),
).implement({
    methods: {
        pack: async (call) => {
            // reconcile the box in this call, recording what the plan applies
            const [row] = await call.execution.store.database
                .select()
                .from(box.table)
                .where(eq(box.table.id, call.input.box));
            await call.execution.store.reconcileResource(
                call,
                box,
                Table.record(box.table, present(row, "the box")),
                async (record, desired) => {
                    packed.push([record.id, desired]);
                },
            );

            return call.target;
        },
    },
});

/** The boxes and wires the scenarios use. */
const ids = {
    first: box.identifier("box-01996ab0-0000-7000-8000-000000000053"),
    second: box.identifier("box-01996ab0-0000-7000-8000-000000000054"),
    wire: wire.identifier("wire-01996ab0-0000-7000-8000-000000000055"),
};

/** The database with the space, its boxes and wires, their access and the journal. */
const boxDatabase = defineDatabase({
    name: "main",
    tables: [
        ...new Set(
            tablesOf({
                packages: [
                    objectPackage,
                    { objects: { space, box, wire, socket, packer }, tables: [] },
                ],
                follows: [],
                tables: [],
            }).tables,
        ),
    ],
});

/** The installation consuming boxes. */
const installationId = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-000000000057");

/** The fields a box of the fixture package starts with. */
const declared = {
    scope: spaceId,
    owner: Subject.object(spacePrincipal(spaceId)),
    definitionPackageId: PackageId.parse("package-01996ab0-0000-7000-8000-000000000056"),
    definitionVersion: "2026.9.0",
    definitionName: "box",
    spec: {},
    approval: "backward-incompatible" as const,
};

/** Boxes a provider stores in memory, each at the size it applied. */
class Boxes {
    /** The applied size of each provisioned box. */
    readonly sizes = new Map<string, number>();
    /** The provisionings left to fail. */
    failures = 0;

    /** Provide the boxes, growing them safely and shrinking them destructively. */
    provider(): Provider<typeof BoxKind, typeof box> {
        return {
            kind: BoxKind,
            code: "memory",
            object: box,
            provision: {
                isPure: false,
                provision: async (record) => {
                    // fail as many provisionings as the scenario asks
                    if (this.failures > 0) {
                        this.failures -= 1;
                        throw new Error("the disk is full");
                    }
                    this.sizes.set(record.id, this.sizes.get(record.id) ?? 0);

                    return { reference: `memory:${record.id}` };
                },
                destroy: async (record) => {
                    this.sizes.delete(record.id);
                },
            },
            reconcile: {
                plan: async (record, desired) => {
                    // refuse consumers requiring different sizes
                    const sizes = [...new Set(desired.map((state) => state.size))];
                    if (sizes.length > 1) {
                        throw unreachablePlan([
                            {
                                target: "size",
                                detail: `consumers require sizes ${sizes.join(" and ")}`,
                            },
                        ]);
                    }

                    // grow safely and shrink destructively to the size required
                    const size = Math.max(0, ...sizes);
                    const current = this.sizes.get(record.id) ?? 0;
                    const action = size > current ? "update" : "replace";
                    const risk = size > current ? "safe" : "destructive";
                    const detail = `resize from ${current} to ${size}`;

                    return {
                        steps: size === current ? [] : [{ action, target: "size", risk, detail }],
                    };
                },
                apply: async (record, desired) => {
                    this.sizes.set(record.id, Math.max(0, ...desired.map((state) => state.size)));
                },
            },
        };
    }
}

/** Digest each desired state of a box. */
function digests(
    states: readonly { size: number }[],
    crypto: Environment["crypto"],
): Promise<Digest[]> {
    return Promise.all(states.map((state) => Digest.json(state, crypto)));
}

/** Serve the boxes and wires of an open space with their providers, beside other served types. */
async function serve(
    world: Environment,
    boxes: Boxes,
    served: readonly ObjectType[] = [box, wire],
) {
    // open the database with the space
    const storage = await TestDatabase.create(boxDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: "universe",
                createdAt: 1,
                updatedAt: 1,
            }),
    );

    // store the claims of the resource names in the universe
    const universe = await TestDatabase.create(
        [
            ...new Set(
                tablesOf({
                    packages: [objectPackage, { objects: { claim }, tables: [] }],
                    follows: [],
                    tables: [],
                }).tables,
            ),
        ],
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => universe.close());

    // serve the boxes through their memory provider and wires through one provisioning nothing
    const wires = { kind: WireKind, code: "memory", object: wire } satisfies Provider<
        typeof WireKind,
        typeof wire
    >;
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf(served, { providers: [boxes.provider(), wires] }),
        machine: machineId,
        database,
        directory: await serveClaims(universe.database, world),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: box.package },
    });

    // reconcile one resource as its kind's control loop does, whether or not it is pending
    const reconcile = async (name: "box" | "wire", id: string) => {
        const controller = present(
            store
                .control()
                .flatMap((set) => set.controllers)
                .find(
                    (each) =>
                        each.name ===
                        ObjectController.job(name === "box" ? box : wire, "provision"),
                ),
            `the ${name} controller`,
        );
        if (!("reconcile" in controller)) {
            throw new TypeError(`controller '${name}' follows its resources`);
        }
        const rows =
            name === "box"
                ? await database
                      .select()
                      .from(box.table)
                      .where(eq(box.table.id, box.identifier(id)))
                : await database
                      .select()
                      .from(wire.table)
                      .where(eq(wire.table.id, wire.identifier(id)));
        await controller.reconcile(rows, reconciliation(world.clock.timeout(5000)));
    };
    const read = async (id: typeof ids.first) =>
        (await database.select().from(box.table).where(eq(box.table.id, id)))[0];

    // store a box's desired states and write their digests and its approval threshold as its space does
    const want = async (
        id: typeof ids.first,
        states: { size: number }[],
        drainingStates: { size: number }[] = [],
    ) => {
        const row = present(await read(id), `box ${id}`);
        for (const state of [...states, ...drainingStates]) {
            await store.blobs.writeJson(state);
        }
        await database.commit(async (transaction) => {
            await store.mutate(
                AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
                {
                    id: RequestId.create(world),
                    calls: [
                        box.call("specify", {
                            ...box.target(row),
                            states: await digests(states, world.crypto),
                            drainingStates: await digests(drainingStates, world.crypto),
                            approval: declared.approval,
                        }),
                    ],
                },
                { transaction },
            );
        });
    };

    return { store, database, reconcile, read, want };
}

test("provision a box once its space is unfenced and active, apply its consumers' growth, and apply a destructive shrink only once its plan is approved", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const boxes = new Boxes();
    const { store, database, reconcile, read, want } = await serve(world, boxes);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(box.table).values(
                Table.completeRow(
                    box.table,
                    Table.values(box.table, {
                        ...declared,
                        approval: null,
                        id: ids.first,
                        name: "first",
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            ),
    );

    // leave the box alone until its space sets its approval threshold, and while a transfer fences its space
    await reconcile("box", ids.first);
    const unset = present(await read(ids.first), "the box without a threshold");
    await want(ids.first, [{ size: 2 }]);
    await database.commit((transaction) =>
        Scope.fence(transaction, spaceId, "machine-elsewhere", now),
    );
    await reconcile("box", ids.first);
    const fenced = present(await read(ids.first), "the fenced box");

    // leave it alone while a suspension holds its space too
    await database.commit((transaction) =>
        Scope.change(transaction, spaceId, { suspendedAt: now }),
    );
    await database.commit((transaction) => Scope.unfence(transaction, spaceId));
    await reconcile("box", ids.first);
    const suspended = present(await read(ids.first), "the suspended box");

    // provision it and grow it to the size its consumer requires once its space resumes
    await database.commit((transaction) =>
        Scope.change(transaction, spaceId, { suspendedAt: null }),
    );
    await reconcile("box", ids.first);
    const grown = present(await read(ids.first), "the grown box");

    // wait for approval of a shrink and leave the waiting box untouched when reconciled again
    await want(ids.first, [{ size: 1 }]);
    await reconcile("box", ids.first);
    const waiting = present(await read(ids.first), "the waiting box");
    await reconcile("box", ids.first);
    const unchanged = present(await read(ids.first), "the unchanged box");

    // apply the approved plan and forget the approval
    const plan = present(waiting.plan, "the waiting plan");
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(box.table)
                .set({ approvedPlan: await Plan.digest(plan, world.crypto) })
                .where(eq(box.table.id, ids.first)),
    );
    await reconcile("box", ids.first);
    const shrunk = present(await read(ids.first), "the shrunk box");

    // store the one state the box needs, and refuse a digest of a state the space lacks
    const stored = await store.blobs.readJson(
        await Digest.json({ size: 1 }, world.crypto),
        schema.jsonObject(),
    );
    const unknown = await refusal(
        store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [
                box.call("specify", {
                    ...box.target(shrunk),
                    states: await digests([{ size: 4 }], world.crypto),
                    drainingStates: [],
                    approval: declared.approval,
                }),
            ],
        }),
    );

    // record the provider, the reference and the host, and apply each size in turn
    expect({
        unset: [unset.reference, unset.conditions],
        fenced: [fenced.reference, fenced.conditions],
        suspended: [suspended.reference, suspended.conditions],
        grown: [
            grown.provider,
            grown.reference,
            grown.machineId,
            grown.conditions["Ready"]?.reason,
        ],
        waiting: [waiting.conditions["Ready"]?.reason, plan.steps],
        unchanged,
        shrunk: [shrunk.conditions["Ready"]?.reason, shrunk.approvedPlan, shrunk.plan],
        sizes: [...boxes.sizes],
        stored,
        unknown,
    }).toEqual({
        unset: [null, {}],
        fenced: [null, {}],
        suspended: [null, {}],
        grown: ["memory", `memory:${ids.first}`, machineId, "Applied"],
        waiting: [
            "AwaitingApproval",
            [
                {
                    action: "replace",
                    target: "size",
                    risk: "destructive",
                    detail: "resize from 2 to 1",
                },
            ],
        ],
        unchanged: waiting,
        shrunk: ["Applied", null, null],
        sizes: [[ids.first, 1]],
        stored: { size: 1 },
        unknown: [
            "BAD_REQUEST",
            "STATE_REQUIRED",
            `desired state set '${await Digest.json({ size: 4 }, world.crypto)}' of '${spaceId}' is required`,
        ],
    });
});

test("recreate a box without the states only draining consumers need once approved, draining until they stop", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const boxes = new Boxes();
    const { database, reconcile, read, want } = await serve(world, boxes);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(box.table).values(
                Table.completeRow(
                    box.table,
                    Table.values(box.table, {
                        ...declared,
                        id: ids.first,
                        name: "first",
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            ),
    );
    await want(ids.first, [{ size: 2 }]);
    await reconcile("box", ids.first);

    // plan a recreation once the active consumers require a size the draining ones conflict with
    await want(ids.first, [{ size: 3 }], [{ size: 2 }]);
    await reconcile("box", ids.first);
    const waiting = present(await read(ids.first), "the waiting box");
    const plan = present(waiting.plan, "the recreation plan");

    // report draining once approved, leaving the size until the draining consumers stop
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(box.table)
                .set({ approvedPlan: await Plan.digest(plan, world.crypto) })
                .where(eq(box.table.id, ids.first)),
    );
    await reconcile("box", ids.first);
    const draining = present(await read(ids.first), "the draining box");
    const sizeWhileDraining = boxes.sizes.get(ids.first);

    // apply the growth once the draining consumers stopped and end the drain
    await want(ids.first, [{ size: 3 }]);
    await reconcile("box", ids.first);
    const applied = present(await read(ids.first), "the recreated box");
    expect({
        waiting: [conditions(waiting), plan.steps.map((step) => [step.action, step.risk])],
        draining: [conditions(draining), draining.approvedPlan, sizeWhileDraining],
        applied: [conditions(applied), boxes.sizes.get(ids.first)],
    }).toEqual({
        waiting: [
            ["AwaitingApproval", undefined],
            [
                ["delete", "backward-incompatible"],
                ["update", "safe"],
            ],
        ],
        draining: [["Recreating", "true"], null, 2],
        applied: [["Applied", "false"], 3],
    });
});

test("retain a deleted box for its window, retain it while an installation consumes it, then destroy it", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const boxes = new Boxes();
    const { database, reconcile, read } = await serve(world, boxes);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(box.table).values(
                Table.completeRow(
                    box.table,
                    Table.values(box.table, {
                        ...declared,
                        id: ids.first,
                        name: "first",
                        retention: { within: { days: 1 } },
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            ),
    );
    await reconcile("box", ids.first);

    // retain the box and its content within its day
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(box.table)
                .set({ deletedAt: now })
                .where(eq(box.table.id, ids.first)),
    );
    await reconcile("box", ids.first);
    const retainedBox = present(await read(ids.first), "the retained box");
    const retained = retainedBox.conditions["Ready"];

    // retain it past its day while an installation consumes it
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(box.table)
                .set({ deletedAt: now - 2 * 86_400_000 })
                .where(eq(box.table.id, ids.first)),
    );
    const consumer = Relationship.encode({
        id: schema
            .identifier("relationship")
            .parse("relationship-01996ab0-0000-7000-8000-000000000058"),
        object: box.reference(spaceId, ids.first),
        relation: CONSUMER,
        subject: principal.installation.reference(spaceId, installationId),
        createdAt: now,
        expiresAt: null,
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(accessRelationship)
                .values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(accessRelationship, consumer),
                    ),
                ),
    );
    await reconcile("box", ids.first);
    const used = present(await read(ids.first), "the used box").conditions["Ready"];

    // destroy its content and finish its deletion once unused
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.id, consumer.id)),
    );
    await reconcile("box", ids.first);
    expect({
        retained: [retained?.reason, retainedBox.retainedUntil],
        used: [used?.reason, used?.message],
        removed: [await read(ids.first), [...boxes.sizes]],
    }).toEqual({
        retained: ["Retained", now + 86_400_000],
        used: ["InUse", `consumed by ${installationId}`],
        removed: [undefined, []],
    });
});

test("retry a failed provisioning without recording it, and provision on the next attempt", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const boxes = new Boxes();
    const { database, reconcile, read } = await serve(world, boxes);
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(box.table).values(
                Table.completeRow(
                    box.table,
                    Table.values(box.table, {
                        ...declared,
                        id: ids.first,
                        name: "first",
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            ),
    );

    // throw the failure, which no declared reason marks lasting, and provision on the next attempt
    boxes.failures = 1;
    const failed = await reconcile("box", ids.first).then(
        () => "reconciled",
        (error: unknown) => (error instanceof Error ? error.message : error),
    );
    const failure = present(await read(ids.first), "the failed box").conditions;
    await reconcile("box", ids.first);
    const ready = present(await read(ids.first), "the provisioned box").conditions["Ready"];
    expect({
        failed: [failed, failure],
        provisioned: ready?.reason,
        sizes: [...boxes.sizes.keys()],
    }).toEqual({
        failed: ["provider 'memory' is unavailable: the disk is full", {}],
        provisioned: "Applied",
        sizes: [ids.first],
    });
});

test("refuse provisioning through a provider that provisions nothing, and finish a deletion without destroying", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { database, reconcile } = await serve(world, new Boxes());
    const now = world.clock.now();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(wire.table).values(
                Table.completeRow(
                    wire.table,
                    Table.values(wire.table, {
                        ...declared,
                        id: ids.wire,
                        name: "wire",
                        definitionName: "wire",
                        retention: "delete",
                        createdAt: now,
                        updatedAt: now,
                    }),
                ),
            ),
    );
    const readLink = async () =>
        (await database.select().from(wire.table).where(eq(wire.table.id, ids.wire)))[0];

    // record that the provider provisions nothing as a lasting failure
    const thrown = await refusal(reconcile("wire", ids.wire));
    const refused = present(await readLink(), "the wire").conditions["Synced"];

    // finish its deletion without destroying anything
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(wire.table)
                .set({ deletedAt: now })
                .where(eq(wire.table.id, ids.wire)),
    );
    await reconcile("wire", ids.wire);
    expect([thrown, refused?.reason, refused?.message, await readLink()]).toEqual([
        [
            "NOT_IMPLEMENTED",
            "PROVISIONING_UNSUPPORTED",
            "provisioning by provider 'memory' of wire is not supported",
        ],
        "ReconcileError",
        "@destack/resource PROVISIONING_UNSUPPORTED: provisioning by provider 'memory' of wire is not supported",
        undefined,
    ]);
});

test("set a resource's name after another kind's resource in its space, refusing a second of its kind", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { store } = await serve(world, new Boxes());
    const { scope, approval: _approval, ...written } = declared;
    const create = (kind: typeof box | typeof wire) =>
        store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [kind.call("create", { ...kind.in(scope), ...written, name: "main" })],
        });

    // create a box and a wire named main, and refuse another box of the name
    const [created] = await create(box);
    const [linked] = await create(wire);
    const taken = await refusal(create(box));

    expect({ names: [created?.name, linked?.name], taken }).toEqual({
        names: ["main", "main"],
        taken: ["CONFLICT", "OBJECT_EXISTS", "'box' with the same 'scope and name' already exists"],
    });
});

/** Read a box's ready reason and draining status. */
function conditions(row: { readonly conditions: Resource["conditions"] }) {
    return [row.conditions["Ready"]?.reason, row.conditions[DRAINING]?.status] as const;
}

test("leave an external kind's resources to their own type's controller, and refuse one for an internal kind's", async () => {
    // serve sockets controlled by their own type, and boxes given a controller of their own
    const world = testSimulation().environment("provisioned");
    const own = { name: "provision", when: {}, reconcile: async () => {} };
    const sockets = socket.implement({ controllers: [own] });
    const implemented = box.implement({ controllers: [own] });
    const { store } = await serve(world, new Boxes(), [box, wire, sockets]);
    const names = store
        .control()
        .flatMap((set) => set.controllers)
        .map((each) => each.name);

    // run the sockets' own controller alone, and refuse a box store
    const job = ObjectController.job(socket, "provision");
    expect(names.filter((name) => name === job)).toEqual([job]);
    await expect(serve(world, new Boxes(), [implemented, wire])).rejects.toThrow(
        new TypeError("resources box cannot have a controller: their kind provides it"),
    );
});

test("refuse a resource type declaring its own controlled trait, which its kind provides", () => {
    expect(() =>
        defineObject({
            name: "socket",
            plural: "sockets",
            title: t`${plural(argument("count"), { one: "Socket", other: "Sockets" })}`,
            scope: space,
            fields: {},
            traits: [provisioned({ kind: SocketKind }), controlled()],
        }),
    ).toThrow(new TypeError("resources 'socket' take their kind's controlled trait"));
});

test("reconcile a box inside a method call, applying its plan through the call's own apply", async () => {
    // serve a box wanting a size, and a packer beside it
    const world = testSimulation().environment("test");
    const boxes = new Boxes();
    const { store, database, read, want } = await serve(world, boxes, [box, wire, packer]);
    const now = world.clock.now();
    const packerId = packer.identifier("packer-01996ab0-0000-7000-8000-000000000057");
    await database.transaction(async (transaction) => {
        await transaction.insert(box.table).values(
            Table.completeRow(
                box.table,
                Table.values(box.table, {
                    ...declared,
                    approval: null,
                    id: ids.first,
                    name: "first",
                    createdAt: now,
                    updatedAt: now,
                }),
            ),
        );
        await transaction.insert(packer.table).values({
            id: packerId,
            scope: spaceId,
            createdAt: now,
            updatedAt: now,
        });
    });
    await want(ids.first, [{ size: 2 }]);

    // pack the box, which reconciles it in the packer's call
    packed.length = 0;
    await database.commit(async (transaction) => {
        await store.mutate(
            AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
            {
                id: RequestId.create(world),
                calls: [packer.call("pack", { id: packerId, spaceId, box: ids.first })],
            },
            { transaction },
        );
    });

    // provision the box and hand its plan to the call's apply, recording it applied
    const row = present(await read(ids.first), "the packed box");
    expect({
        packed,
        provider: [...boxes.sizes],
        conditions: conditions(row),
        applied: row.appliedStates.length,
    }).toEqual({
        packed: [[ids.first, [{ size: 2 }]]],
        // provisioned at no size, as the call's apply ran in the provider's place
        provider: [[ids.first, 0]],
        conditions: ["Applied", undefined],
        applied: 1,
    });
});
