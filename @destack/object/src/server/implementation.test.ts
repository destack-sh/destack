import { testSimulation, testEvents, TestObjectStore } from "../test/index.ts";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { users } from "../../tests/fixture/user.ts";
import { defineServer } from "./index.ts";
import { expect, expectTypeOf, onTestFinished, refusal, test } from "@destack/test";
import { TestDatabase } from "@destack/db/test";
import { PackageVersion } from "@destack/package";
import { schema, type Identifier, Uuid } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import {
    CallError,
    defineHandler,
    defineObject,
    field,
    type ObjectServer,
    Package,
} from "@destack/object";
import { TABLE, type Table } from "@destack/db";
import type { Watch } from "@destack/db/database";
import { project, task, tasksDatabase, tasksPackage } from "../../tests/fixture/task.ts";
import type { MethodInput } from "../index.ts";
import { principal } from "@destack/access";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { testCallKey } from "@destack/object/test";
import { ObjectStore } from "./store.ts";
import { testLocal } from "../test/server.ts";

/** The space with the projects. */
const spaceId = schema.identifier("space").parse(`space-01996ab0-0000-7000-8000-00000000a00a`);

test("plan a project", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(tasksDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // serve the space's tasks to users identified by their bearer credential
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(tasksPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(tasksPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const as = (caller: Identifier<"user">) => served.as(caller).client(tasksPackage);
    const alice = as(users.alice);
    const bob = as(users.bob);
    const carol = as(users.carol);
    const dave = as(users.dave);

    // let the owner create a project and a budgeted task assigned to another user
    const launch = await alice.project.create({
        spaceId,
        name: "Launch",
    });
    expect(launch.owner.id).toBe(users.alice);
    const announce = await alice.task.create({
        spaceId,
        parent: { id: launch.id },
        title: "Write the announcement",
        assignee: principal.user.reference("universe", users.bob),
        priority: "high",
        budget: 500,
        due: 1_790_000_000_000,
    });
    expect([announce.author.id, announce.status, announce.budget, announce.due]).toEqual([
        users.alice,
        "open",
        500,
        1_790_000_000_000,
    ]);

    // let the assignee read and work the task without planning it or seeing its budget
    const assigned = await bob.task.get({ scope: spaceId, id: announce.id });
    expect([assigned.title, "budget" in assigned]).toEqual(["Write the announcement", false]);
    await bob.task.start({ spaceId, id: announce.id });
    expect(
        await refusal(
            bob.task.update({
                spaceId,
                id: announce.id,
                revision: 2,
                title: "Rename",
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'task.write' is forbidden: user 'universe/${users.bob}' cannot write task '${spaceId}/${announce.id}'`,
    ]);
    expect(await refusal(bob.project.get({ scope: spaceId, id: launch.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `project '${launch.id}' not found`,
    ]);

    // let a user ask to join, and plan once the owner accepts
    const launched = project.reference(spaceId, launch.id);
    const asked = await carol.invitation.create({
        object: launched,
        relation: "member",
        subject: person(users.carol),
        purpose: "help with the launch",
    });
    expect(
        (
            await alice.invitation.findMany({
                scope: spaceId,
                where: { object: { id: launch.id } },
            })
        ).map((invitation) => invitation.purpose),
    ).toEqual(["help with the launch"]);
    await alice.invitation.accept({
        scope: spaceId,
        id: asked.id,
    });
    const listed = await carol.task.findMany({
        scope: spaceId,
        where: { parent: { id: launch.id } },
    });
    expect(listed.map((item) => [item.title, item.status, "budget" in item])).toEqual([
        ["Write the announcement", "active", false],
    ]);
    await carol.task.create({
        spaceId,
        parent: { id: launch.id },
        title: "Book the venue",
    });
    expect(
        await refusal(
            carol.task.update({
                spaceId,
                id: announce.id,
                revision: 2,
                budget: 900,
            }),
        ),
    ).toEqual(["FORBIDDEN", "FIELD_DENIED", "field 'budget' is forbidden: not writable"]);

    // let everyone reading a task remark on it
    await bob.remark.create({
        spaceId,
        parent: { id: announce.id },
        text: "Draft is ready",
    });
    expect(
        (
            await carol.remark.findMany({ scope: spaceId, where: { parent: { id: announce.id } } })
        ).map((item) => [item.author.id, item.text]),
    ).toEqual([[users.bob, "Draft is ready"]]);
    await bob.task.complete({
        spaceId,
        id: announce.id,
    });

    // follow up a task of another space by its address
    const origin = ObjectReference.parse({
        packageId: task.package.id,
        type: "task",
        scope: schema.identifier("space").parse(`space-${Uuid.v7(world)}`),
        id: schema.identifier("task").parse(`task-${Uuid.v7(world)}`),
    });
    const followUp = await alice.task.create({
        spaceId,
        parent: { id: launch.id },
        title: "Reuse last year's checklist",
        origin: Subject.object(origin),
    });
    expect(followUp.origin).toEqual(origin);

    // refuse requests for another space than the caller authenticated for
    const elsewhere = schema.identifier("space").parse(`space-${Uuid.v7(world)}`);
    expect(await refusal(alice.project.get({ scope: elsewhere, id: launch.id }))).toEqual([
        "NOT_FOUND",
        "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
        `scope '${elsewhere}' in the request's scope not found`,
    ]);

    // hide the project from users with no relation to it
    expect(await dave.project.findMany({ scope: spaceId })).toEqual([]);
    expect(await refusal(dave.task.get({ scope: spaceId, id: announce.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${announce.id}' not found`,
    ]);
});

test("serve a handled type", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(tasksDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // run the handled project's create in place of the plain one
    const frozen = project.implement({
        methods: {
            create: async () => {
                throw CallError.http("CONFLICT", { message: "projects are frozen" });
            },
        },
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(defineServer(tasksPackage, { types: [frozen] }))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(tasksPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());
    const alice = served.as(users.alice).client(tasksPackage);
    await expect(alice.project.create({ spaceId, name: "Launch" })).rejects.toEqual(
        CallError.http("CONFLICT", { message: "projects are frozen" }),
    );
});

/** Reference a user principal by identifier. */
function person(id: Identifier<"user">) {
    return principal.user.reference("universe", id);
}

test("type call input fields", () => {
    // read defaulted, optional and identifier fields as their values, never as unknown
    type Update = MethodInput<typeof task, "update">;
    type Create = MethodInput<typeof task, "create">;
    expectTypeOf<Update["priority"]>().toEqualTypeOf<
        "low" | "normal" | "high" | "urgent" | undefined
    >();
    expectTypeOf<Update["due"]>().toEqualTypeOf<number | null | undefined>();
    expectTypeOf<Update["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Update["assignee"]>().toEqualTypeOf<
        | (Omit<
              Partial<Pick<ObjectReference, "packageId" | "type">> &
                  Pick<ObjectReference, "scope"> & { readonly id: Identifier<"user"> },
              "id"
          > & { readonly id: string })
        | null
        | undefined
    >();
    expectTypeOf<Create["parent"]>().toEqualTypeOf<
        Partial<Omit<ObjectReference, "id">> & { readonly id: string }
    >();
    expectTypeOf<Create["id"]>().toEqualTypeOf<string | undefined>();
});

test("refuse server code a package cannot run", () => {
    // give the project an archive in its handler
    const handler = defineHandler(
        project,
        { update: async (_call, next) => next() },
        { package: project.package },
    );

    // refuse the same phase in the server, and a handler of a type the package does not declare
    expect(() =>
        defineServer(tasksPackage, {
            handlers: [handler],
            objects: { project: { methods: { update: async (_call, next) => next() } } },
        }),
    ).toThrow(
        new TypeError(
            "server of 'project' is invalid: its handler has phase 'handle' of 'update' too",
        ),
    );
    expect(() =>
        defineServer(Package.of(tasksPackage, { objects: [task] }), { handlers: [handler] }),
    ).toThrow(
        new TypeError(
            `server of '${tasksPackage.name}' is invalid: does not declare object 'project'`,
        ),
    );
});

/** Read the refusal of a color a table does not log. */
function unlogged(table: Table): string {
    return `job 'destack.task.sort' reads fields 'color' that table '${table[TABLE].sqlName}' does not log`;
}

/** Serve a controller of tasks that watches projects. */
function serveWatching(change: Partial<Watch>) {
    return () =>
        defineServer(tasksPackage, {
            objects: {
                task: {
                    controllers: [
                        {
                            name: "sort",
                            reads: [
                                {
                                    table: project.table,
                                    fields: ["name"],
                                    on: { id: "id" },
                                    ...change,
                                },
                            ],
                            reconcile: async () => {},
                        },
                    ],
                },
            },
        });
}

test("refuse a controller of an unknown name", () => {
    // refuse a name in a field, a condition and either side of the keys
    const watched = unlogged(project.table);
    expect(serveWatching({ fields: ["color"] })).toThrow(watched);
    expect(serveWatching({ where: { color: "red" } })).toThrow(
        "condition is invalid: missing field 'color'",
    );
    expect(serveWatching({ on: { id: "color" } })).toThrow(watched);
    expect(serveWatching({ on: { color: "id" } })).toThrow(unlogged(task.table));

    // serve the names both tables log
    expect(serveWatching({})().package).toBe(tasksPackage);
});

test("refuse a custom method without code beside one with it", () => {
    // declare boxes that open and close
    const box = defineObject(
        {
            name: "box",
            plural: "boxes",
            title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
            scope: space,
            fields: { isOpen: field.boolean().default(false) },
            access: { permissions: ["read", "write"] },
        },
        (method) => ({
            open: method.mutation({ title: t.context("action")`Open`, permission: "write" }),
            close: method.mutation({ title: t.context("action")`Close`, permission: "write" }),
        }),
        { package: task.package },
    );
    const boxes = Package.of(task.package, { objects: [box] });
    const refused = new TypeError("server of 'box' is invalid: method 'close' does not have code");
    const open = defineHandler(
        box,
        { open: async (call) => call.update({ isOpen: true }) },
        { package: box.package },
    );
    const close: ObjectServer<typeof box> = {
        methods: { close: async (call) => call.update({ isOpen: false }) },
    };

    // refuse the half of a handler or of a server alone, and serve both halves, or no code at all
    expect(() => defineServer(boxes, { handlers: [open] })).toThrow(refused);
    expect(() =>
        defineServer(boxes, {
            objects: { box: { methods: { open: async (call) => call.update({ isOpen: true }) } } },
        }),
    ).toThrow(refused);
    expect([
        defineServer(boxes, { handlers: [open], objects: { box: close } }).package,
        defineServer(boxes, {}).package,
    ]).toEqual([boxes, boxes]);
});
