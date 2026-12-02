import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, schema } from "@destack/schema";
import { Scope, type Call, RequestId } from "@destack/sync";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { device } from "../object/device.ts";
import { testSimulation, testEvents, serversOf, TestObjectStore } from "../test/index.ts";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { subjectContext, testCallKey } from "@destack/object/test";
import { tablesOf } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import objectPackage from "../package.ts";

/** A device's tasks, created open or started, then moved through their state's transitions. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field
                .state({
                    initial: "open",
                    final: ["done", "canceled"],
                    transitions: {
                        start: { from: ["open"], to: "started", permission: "update" },
                        complete: { from: ["open", "started"], to: "done", permission: "update" },
                        cancel: { from: ["open"], to: "canceled", permission: "update" },
                        reopen: { from: ["done"], to: "open", permission: "update" },
                    },
                })
                .labeled(t`Status`),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                update: through("device", "use"),
            },
        },
    },
    (method) => ({
        create: method.create("create", { fields: ["title", "status"] }),
        update: method.update("update"),
    }),
);

test("move state by transition", async () => {
    // create a task, then set its status and title in one update, and its status back
    const tasks = await openTasks();
    const created = await tasks.task.create({ title: "Write" }).predicted;
    await tasks.task.update({ id: created.id, status: "done", title: "Written" });
    const done = await tasks.task.findFirst({ where: { id: created.id } });
    await tasks.task.update({ id: created.id, status: "open" });
    const reopened = await tasks.task.findFirst({ where: { id: created.id } });

    expect([done?.status, done?.title, reopened?.status]).toEqual(["done", "Written", "open"]);
});

test("complete by labeled transition", async () => {
    // call the transition the labeled field declares, typed and served as a method
    const tasks = await openTasks();
    const created = await tasks.task.create({ title: "Write" }).predicted;
    await tasks.task.complete({ id: created.id });
    const done = await tasks.task.findFirst({ where: { id: created.id } });

    expect([task.fields.status.label, done?.status]).toEqual([t`Status`, "done"]);
});

test("refuse unreachable states", async () => {
    // finish a task, then cancel it, which only an open task may be
    const tasks = await openTasks();
    const created = await tasks.task.create({ title: "Write" }).predicted;
    await tasks.task.update({ id: created.id, status: "done" });
    const canceled = tasks.task.update({ id: created.id, status: "canceled" });

    await expect(canceled).rejects.toMatchObject({
        reason: "TRANSITION_BLOCKED",
        message: "cannot move task 'status' from 'done' to 'canceled': missing transition",
    });
});

test("create in an unfinished state", async () => {
    // create one task in the initial state and one already started
    const tasks = await openTasks();
    const open = await tasks.task.create({ title: "Write" }).predicted;
    const started = await tasks.task.create({ title: "Read", status: "started" }).predicted;

    expect([open.status, started.status]).toEqual(["open", "started"]);
});

test("refuse a creation in a final state", async () => {
    // create a task done, which only a transition reaches
    const tasks = await openTasks();
    const done = tasks.task.create({ title: "Write", status: "done" }).predicted;

    expect(await refusal(done)).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        'invalid input: status: invalid option: expected one of "open"|"started"',
    ]);
});

test("undo along transitions", () => {
    // undo a completion, which reopening reverses, and a cancellation, which nothing reverses
    const { update } = task.methods;
    const scope = present(task.route.field, "the task's scope field");
    const undo = (status: string) =>
        update.inverse?.({
            object: task,
            name: "update",
            input: { [scope]: "device-1", id: "task-1", status },
            before: { status: "open" },
            after: { status },
            current: { status },
        });

    expect([undo("done"), undo("canceled")]).toEqual([
        [
            {
                type: task.typeReference,
                method: "update",
                release: task.package.version,
                edition: 1,
                input: { [scope]: "device-1", id: "task-1", status: "open" },
            },
        ],
        undefined,
    ]);
});

/** Store a device's tasks in memory, as the device. */
async function openTasks(): Promise<DeviceReplica<{ task: typeof task }>> {
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const id = Identifier.create("device", environment);
    const caller = principal.device.reference(Scope.universe.id, id);
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { task },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's tasks call no server")),
    });
    onTestFinished(() => client.$close());

    return client;
}

/** The space the articles live in. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000051");

/** A review machine shared by the declarations below. */
const review = {
    initial: "pending",
    final: ["approved"],
    transitions: { approve: { from: ["pending"], to: "approved", permission: "review" } },
} as const;

test("change state by transitions", () => {
    const article = defineObject({
        name: "article",
        plural: "articles",
        title: t`${plural(argument("count"), { one: "Article", other: "Articles" })}`,
        scope: space,
        fields: { title: field.string(), review: field.state(review).optional() },
        access: {
            permissions: ["write", "review"],
        },
    });

    // create and update the state, and add its transition through the modifier
    expect([article.created, article.updated, Object.keys(article.methods).toSorted()]).toEqual([
        ["title", "review"],
        ["title", "review"],
        ["approve", "attach", "create", "delete", "detach", "get", "list", "update"],
    ]);
});

test("record transition fields", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve articles whose rejection records its reason, with the space's owner as owner
    const article = defineObject(
        {
            name: "article",
            plural: "articles",
            title: t`${plural(argument("count"), { one: "Article", other: "Articles" })}`,
            scope: space,
            fields: {
                title: field.string(),
                reason: field.string().optional(),
                review: field.state({
                    initial: "pending",
                    final: ["rejected"],
                    transitions: {
                        reject: {
                            from: ["pending"],
                            to: "rejected",
                            permission: "review",
                            fields: ["reason"],
                        },
                    },
                }),
            },
            access: {
                permissions: ["write", "review"],
            },
        },
        (method) => ({ create: method.create("write") }),
    );
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { article }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([article]),
        policies: [space],
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: article.package },
    });
    await openSpace(database, world, SPACE_ID);
    const caller = subjectContext(spacePrincipal(SPACE_ID), SPACE_ID, {
        environment: world,
    }).access();
    const mutate = (call: Call) =>
        store.mutate(caller, { id: RequestId.create(world), calls: [call] });

    // reject an article with its reason, and refuse a rejection without one
    const [created] = await mutate(article.call("create", { spaceId: SPACE_ID, title: "Draft" }));
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);
    const rejection = article.call("reject", { spaceId: SPACE_ID, id, reason: "off topic" });
    const { reason: _reason, ...unreasoned } = rejection.input;
    const refused = await refusal(mutate({ ...rejection, input: unreasoned }));
    await mutate(rejection);
    const [row] = await database.select().from(article.table);
    expect({ refused, stored: [row?.review, row?.reason] }).toEqual({
        refused: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: reason: invalid input: expected string, received undefined",
        ],
        stored: ["rejected", "off topic"],
    });
});
