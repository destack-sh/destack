import { Caller, none, principal, through } from "@destack/access";
import { ObjectStore } from "../server/store.ts";
import { Journal } from "../audit/journal.ts";
import { connectBunSqlite } from "@destack/db/bun";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, schema } from "@destack/schema";
import { Scope, type Call, RequestId } from "@destack/sync";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica, type DeviceClient } from "../device/index.ts";
import { field, StateMachine } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { definePackage } from "../declare/package.ts";
import type { Layout } from "../presentation/layout.ts";
import type { Simulation } from "@destack/environment/simulation";
import { device } from "../object/device.ts";
import { testSimulation, testEvents, serversOf, testIdentity } from "../test/index.ts";
import { defineDatabase } from "@destack/db";
import { Failure } from "@destack/error";
import { TestDatabase } from "@destack/db/test";
import { subjectContext, testCallKey } from "@destack/object/test";
import { tablesOf } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import objectPackage from "../package.ts";

/** A device's tasks, done or reopened through their state's transitions. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field
                .state({
                    initial: "open",
                    final: ["done", "canceled"],
                    states: { done: { title: t`Done` } },
                    transitions: {
                        complete: { from: ["open"], to: "done", permission: "write" },
                        cancel: { from: ["open"], to: "canceled", permission: "write" },
                        reopen: { from: ["done"], to: "open", permission: "write" },
                        archive: { from: ["done"], to: "archived", permission: "write" },
                    },
                })
                .labeled(t`status`),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
            },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title", "status"] }),
        update: method.update(),
    }),
);

/** A device's chores, which move between any of their states. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field
                .state({
                    initial: "todo",
                    final: ["done"],
                    moves: "any",
                    states: {
                        todo: { title: t`To do` },
                        started: { title: t`Started` },
                        done: { title: t`Done` },
                    },
                    transitions: {
                        complete: { from: ["todo", "started"], to: "done", permission: "write" },
                    },
                })
                .labeled(t`status`),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
            },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title", "status"] }),
        update: method.update(),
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

    expect([task.fields.status.label, done?.status]).toEqual([t`status`, "done"]);
});

test("stamp the time a state changes", async () => {
    // create a task, then finish it a day later
    const simulation = testSimulation();
    const tasks = await openTasks(simulation);
    const created = await tasks.task.create({ title: "Write" }).predicted;
    const start = simulation.clock.now();
    await simulation.jump(start + DAY);
    await tasks.task.complete({ id: created.id });
    const done = await tasks.task.findFirst({ where: { id: created.id } });

    // stamp the creation's time, then the completion's
    expect([created.statusChangedAt, done?.statusChangedAt]).toEqual([start, start + DAY]);
});

test("show the objects finished within a window", async () => {
    // finish one task, a second two days later, and leave a third open
    const simulation = testSimulation();
    const tasks = await openTasks(simulation);
    const [early, late] = await Promise.all(
        ["Plan", "Write"].map(async (title) => await tasks.task.create({ title }).predicted),
    );
    await tasks.task.create({ title: "Ship" }).predicted;
    await tasks.task.complete({ id: present(early, "a task").id });
    await simulation.jump(simulation.clock.now() + 2 * DAY);
    await tasks.task.complete({ id: present(late, "a task").id });

    // show the open task and the one finished within the past day, then the open one alone
    const titles = async (completed: Layout["completed"]) => {
        const layout: Layout = {
            name: "all",
            title: t`All`,
            display: { kind: "list" },
            orderBy: { title: "asc" },
            ...(completed === undefined ? {} : { completed }),
        };
        const [group] = await tasks.task.groups({ layout });

        return present(group, "the one group").rows.map((row) => row.title);
    };

    expect([await titles("all"), await titles("day"), await titles("none")]).toEqual([
        ["Plan", "Ship", "Write"],
        ["Ship", "Write"],
        ["Ship"],
    ]);
});

test("guard the time a state changes as the state", () => {
    // follow a review only reviewers read, and a stage anyone with the object reads
    const review = {
        initial: "pending",
        final: ["approved"],
        transitions: { approve: { from: ["pending"], to: "approved", permission: "review" } },
    };
    const guarded = field.state(review).guard({ read: "review" });
    const open = field.state(review);

    expect([guarded.changeTime().access, open.changeTime().access]).toEqual([
        { read: "review" },
        undefined,
    ]);
});

test("refuse unreachable states", async () => {
    // finish a task, then cancel it, which only an open task may be
    const tasks = await openTasks();
    const created = await tasks.task.create({ title: "Write" }).predicted;
    await tasks.task.update({ id: created.id, status: "done" });
    const canceled = await tasks.task.update({ id: created.id, status: "canceled" }).then(
        () => undefined,
        (error: unknown) => Failure.of(error),
    );

    // name the task by its title, and each state by its title, else its name
    expect(canceled).toEqual({
        code: "PRECONDITION_FAILED",
        reason: "TRANSITION_BLOCKED",
        domain: "@destack/object",
        message: "cannot move task 'status' from 'done' to 'canceled': missing transition",
        data: { title: "Write", from: t`Done`, to: "canceled" },
    });
});

test("allow the values a state's transitions reach", () => {
    // stay, follow a transition, skip one, change a plain field
    const done = { title: "Write", status: "done" };
    const allowed = [
        { status: "done" },
        { status: "open" },
        { status: "canceled" },
        { title: "Read", status: "archived" },
    ].map((values) => task.allows(done, values));

    expect(allowed).toEqual([true, true, false, true]);
});

test("move state freely when the machine allows any move", async () => {
    // create a chore started, finish it, then move it back, which no transition does
    const tasks = await openTasks();
    const created = await tasks.chore.create({ title: "Sweep", status: "started" }).predicted;
    await tasks.chore.complete({ id: created.id });
    await tasks.chore.update({ id: created.id, status: "started" });
    const moved = await tasks.chore.findFirst({ where: { id: created.id } });

    // offer every state from any state, and allow every move
    const machine = present(chore.fields.status.machine, "the chore's machine");
    expect({
        created: created.status,
        moved: moved?.status,
        next: StateMachine.next(machine, "done"),
        allows: chore.allows({ status: "done" }, { status: "todo" }),
    }).toEqual({
        created: "started",
        moved: "started",
        next: ["done", "todo", "started"],
        allows: true,
    });
});

test("create in a state one transition reaches", async () => {
    // create a task done, which completing an open one reaches, and refuse one archived, which nothing reaches at once
    const tasks = await openTasks();
    const created = await tasks.task.create({ title: "Write", status: "done" }).predicted;
    const done = await tasks.task.findFirst({ where: { id: created.id } });
    const archived = refusal(tasks.task.create({ title: "Old", status: "archived" }).predicted);

    expect({ done: done?.status, archived: await archived }).toEqual({
        done: "done",
        archived: [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot create task with 'status' 'archived': missing transition from 'open'",
        ],
    });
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

/** A device's sprints, whose finish carries their open items to another sprint. */
const sprint = defineObject(
    {
        name: "sprint",
        plural: "sprints",
        title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            endsAt: field.integer().optional(),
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
                            carry: {
                                relation: "items",
                                where: { status: "open" },
                                into: { status: "running" },
                            },
                        },
                    },
                })
                .labeled(t`status`),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
            },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title", "status"] }),
        update: method.update(),
    }),
);

/** A device's sprint items, open or done. */
const item = defineObject(
    {
        name: "item",
        plural: "items",
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]).labeled(t`status`),
            sprint: field.reference(() => sprint).optional(),
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
            },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title", "status", "sprint"] }),
        update: method.update(),
    }),
);

test("carry open items to the next sprint", async () => {
    // plan two sprints, the first with an open and a done item
    const { client, scope } = await openSprints();
    const first = await client.sprint.create({ title: "One" }).predicted;
    const next = await client.sprint.create({ title: "Two" }).predicted;
    const at = (row: { readonly id: string }) => sprint.reference(scope, row.id);
    await client.item.create({ title: "Draft", status: "open", sprint: at(first) }).predicted;
    await client.item.create({ title: "Ship", status: "done", sprint: at(first) }).predicted;

    // finish the first, carrying its open item to the next
    await client.sprint.finish({ id: first.id, endsAt: 1, carryTo: at(next) });
    const items = await client.item.findMany({ orderBy: { title: "asc" } });

    expect(items.map((row) => [row.title, row.sprint?.id])).toEqual([
        ["Draft", next.id],
        ["Ship", first.id],
    ]);
});

test("refuse carrying to a finished sprint or the sprint itself", async () => {
    // finish one sprint, then finish another into it and into itself
    const { client, scope } = await openSprints();
    const finished = await client.sprint.create({ title: "Old" }).predicted;
    await client.sprint.finish({ id: finished.id, endsAt: 1, carryTo: null });
    const current = await client.sprint.create({ title: "Now" }).predicted;
    await client.item.create({
        title: "Draft",
        status: "open",
        sprint: sprint.reference(scope, current.id),
    }).predicted;

    expect({
        finished: await refusal(
            client.sprint.finish({
                id: current.id,
                endsAt: 1,
                carryTo: sprint.reference(scope, finished.id),
            }),
        ),
        itself: await refusal(
            client.sprint.finish({
                id: current.id,
                endsAt: 1,
                carryTo: sprint.reference(scope, current.id),
            }),
        ),
    }).toEqual({
        finished: [
            "BAD_REQUEST",
            "MOVE_INVALID",
            `sprint '${finished.id}' is invalid: outside where 'items' may move`,
        ],
        itself: [
            "BAD_REQUEST",
            "MOVE_INVALID",
            `sprint '${current.id}' is invalid: carries to itself`,
        ],
    });
});

test("carry to no sprint", async () => {
    // finish a sprint into the backlog, which clears its open items' sprint
    const { client, scope } = await openSprints();
    const only = await client.sprint.create({ title: "Only" }).predicted;
    const open = await client.item.create({
        title: "Draft",
        status: "open",
        sprint: sprint.reference(scope, only.id),
    }).predicted;
    await client.sprint.finish({ id: only.id, endsAt: 1, carryTo: null });
    const moved = await client.item.findFirst({ where: { id: open.id } });

    expect(moved?.sprint).toBeNull();
});

test("carry items in the server's transaction", async () => {
    // serve a space's sprints and items, acting as the space
    const world = testSimulation().environment("test");
    const objects = { "team-sprint": teamSprint, "team-item": teamItem };
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([teamSprint, teamItem]),
        policies: [space],
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: teamSprint.package },
    });
    await openSpace(database, world, SPACE_ID);
    const caller = subjectContext(spacePrincipal(SPACE_ID), SPACE_ID, {
        environment: world,
    }).access();
    const mutate = (call: Call) =>
        store.mutate(caller, { id: RequestId.create(world), calls: [call] });

    // finish a sprint with an open item into the next
    const first = idOf(
        (await mutate(teamSprint.call("create", { spaceId: SPACE_ID, title: "One" })))[0],
    );
    const next = idOf(
        (await mutate(teamSprint.call("create", { spaceId: SPACE_ID, title: "Two" })))[0],
    );
    const sprintOf = teamSprint.reference(SPACE_ID, first);
    await mutate(
        teamItem.call("create", {
            spaceId: SPACE_ID,
            title: "Draft",
            status: "open",
            sprint: sprintOf,
        }),
    );
    const finishing = RequestId.create(world);
    await store.mutate(caller, {
        id: finishing,
        calls: [
            teamSprint.call("finish", {
                spaceId: SPACE_ID,
                id: first,
                carryTo: teamSprint.reference(SPACE_ID, next),
            }),
        ],
    });
    const rows = await database.select().from(teamItem.table);

    // record the finish and the update it nested as the request's steps, in the order they started
    const recorded = await database.log.request(
        Caller.key(caller),
        Journal.request(SPACE_ID, finishing),
    );
    const steps = schema
        .array(
            schema.looseObject({
                object: schema.looseObject({ type: schema.string() }),
                name: schema.string(),
                before: schema.jsonObject(),
                after: schema.jsonObject(),
            }),
        )
        .parse(recorded?.steps);
    expect({
        sprints: rows.map((row) => row.sprintId),
        steps: steps.map(({ object, name, before, after }) => {
            // read the state a sprint step moved, the sprint an item step moved to
            const moved = object.type === "team-sprint" ? "status" : "sprint";

            return [object.type, name, before[moved], after[moved]];
        }),
    }).toEqual({
        sprints: [next],
        steps: [
            ["team-sprint", "finish", "running", "finished"],
            [
                "team-item",
                "update",
                teamSprint.reference(SPACE_ID, first),
                teamSprint.reference(SPACE_ID, next),
            ],
        ],
    });
});

test("refuse a carry by no reference back to its type", () => {
    // declare a sprint carrying a relation nothing derives
    const stray = defineObject(
        {
            name: "stray-sprint",
            plural: "stray-sprints",
            title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
            scope: space,
            fields: {
                status: field
                    .state({
                        initial: "running",
                        final: ["finished"],
                        moves: "any",
                        states: {
                            running: { title: t`Running` },
                            finished: { title: t`Finished` },
                        },
                        transitions: {
                            finish: {
                                from: ["running"],
                                to: "finished",
                                permission: "write",
                                carry: { relation: "notes" },
                            },
                        },
                    })
                    .labeled(t`status`),
            },
            access: { permissions: ["create", "write"] },
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );

    expect(() => definePackage({ ...testIdentity, objects: [stray] })).toThrow(
        new TypeError(
            "carry 'notes' of object 'stray-sprint' is invalid: names no reference to it",
        ),
    );
});

/** Read the identifier of a created row. */
function idOf(row: unknown): string {
    return schema.looseObject({ id: schema.string() }).parse(row).id;
}

/** A space's sprints, whose finish carries their open items to another sprint. */
const teamSprint = defineObject(
    {
        name: "team-sprint",
        plural: "team-sprints",
        title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
        scope: space,
        fields: {
            title: field.string(),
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
                            carry: { relation: "team-items", where: { status: "open" } },
                        },
                    },
                })
                .labeled(t`status`),
        },
        access: { permissions: ["create", "write"] },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A space's sprint items, open or done. */
const teamItem = defineObject(
    {
        name: "team-item",
        plural: "team-items",
        title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
        scope: space,
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]),
            sprint: field.reference(() => teamSprint).optional(),
        },
        access: { permissions: ["create", "write"] },
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Store a device's sprints and items in memory, as the device. */
async function openSprints() {
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const id = Identifier.create("device", environment);
    const caller = principal.device.reference(Scope.universe.id, id);
    await DeviceReplica.migrate(database, caller.id, { sprint, item });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { sprint, item },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's sprints call no server")),
    });
    onTestFinished(() => client.$close());

    return { client, scope: caller.id };
}

/** Store a device's tasks in memory, as the device. */
async function openTasks(
    simulation: Simulation = testSimulation(),
): Promise<DeviceClient<{ task: typeof task; chore: typeof chore }>> {
    const environment = simulation.environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const id = Identifier.create("device", environment);
    const caller = principal.device.reference(Scope.universe.id, id);
    await DeviceReplica.migrate(database, caller.id, { task, chore });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { task, chore },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's tasks call no server")),
    });
    onTestFinished(() => client.$close());

    return client;
}

/** A day in milliseconds. */
const DAY = 86_400_000;

/** The space the articles live in. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000051");

/** A review machine shared by the declarations below. */
const review = {
    initial: "pending",
    final: ["approved"],
    transitions: { approve: { from: ["pending"], to: "approved", permission: "review" } },
} as const;

test("change state by transitions", () => {
    const article = defineObject(
        {
            name: "article",
            plural: "articles",
            title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
            scope: space,
            fields: { title: field.string(), review: field.state(review).optional() },
            access: {
                permissions: ["write", "review"],
            },
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );

    // write the state at creation and after, and add its transition through the modifier
    expect([article.created, article.updated, Object.keys(article.methods).toSorted()]).toEqual([
        ["title", "review"],
        ["title", "review"],
        ["approve", "attach", "create", "detach", "get", "list", "undo", "update"],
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
            title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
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
        (method) => ({ create: method.create() }),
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([article]),
        policies: [space],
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

    // create an article and reject it in one request, under the rejection's permission and fields
    const spam = Identifier.create("article", world);
    await store.mutate(caller, {
        id: RequestId.create(world),
        calls: [
            article.call("create", { spaceId: SPACE_ID, id: spam, title: "Spam" }),
            article.call("reject", { spaceId: SPACE_ID, id: spam, reason: "spam" }),
        ],
    });
    const rows = await database.select().from(article.table);
    const stored = (wanted: string) => {
        const row = present(
            rows.find((each) => each.id === wanted),
            `article '${wanted}'`,
        );

        return [row.review, row.reason];
    };

    // expect the refusal, the rejection, and the article created rejected
    expect({ refused, stored: stored(id), created: stored(spam) }).toEqual({
        refused: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: reason: invalid input: expected string, received undefined",
        ],
        stored: ["rejected", "off topic"],
        created: ["rejected", "spam"],
    });
});

test("require a created state's transition permission", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve articles any reader of the space writes, and nobody but its owner approves
    const article = defineObject(
        {
            name: "article",
            plural: "articles",
            title: t`${plural(argument("count"), { one: "article", other: "articles" })}`,
            scope: space,
            fields: { title: field.string(), review: field.state(review) },
            access: {
                permissions: { write: through("scope", "read"), review: none() },
            },
        },
        (method) => ({ create: method.create() }),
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([article]),
        policies: [space],
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: article.package },
    });
    await openSpace(database, world, SPACE_ID);

    // create as a reader: a pending article, and an approved one, which takes the approval's permission
    const reader = principal.user.reference(Scope.universe.id, Identifier.create("user", world));
    const caller = subjectContext(reader, SPACE_ID, { environment: world }).access();
    const create = (id: string, state: "pending" | "approved") =>
        store.mutate(caller, {
            id: RequestId.create(world),
            calls: [
                article.call("create", { spaceId: SPACE_ID, id, title: "Draft", review: state }),
            ],
        });
    await create(Identifier.create("article", world), "pending");
    const id = Identifier.create("article", world);
    const approved = await refusal(create(id, "approved"));
    const rows = await database.select().from(article.table);

    // expect the approved one refused and rolled back
    expect({ approved, stored: rows.map((row) => row.review) }).toEqual({
        approved: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'article.review' is forbidden: user '${reader.scope}/${reader.id}' cannot review article '${SPACE_ID}/${id}'`,
        ],
        stored: ["pending"],
    });
});
