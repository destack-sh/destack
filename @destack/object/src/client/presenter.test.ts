import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { ObjectCollection, ObjectRemote, type ObjectSource } from "./index.ts";
import { QuerySubject, type Subscription } from "./query.ts";
import type { FindResult } from "../query/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { device } from "../object/device.ts";
import { Choice } from "../presentation/choice.ts";
import { ObjectFacet } from "../presentation/facet.ts";
import { ObjectTotals } from "../presentation/totals.ts";
import { ObjectGroup, Layout } from "../presentation/layout.ts";
import { nested, orderable, trashable } from "../trait/index.ts";
import { testSimulation } from "../test/index.ts";

/** The permissions of a device's own objects. */
const access = {
    permissions: {
        read: through("device", "use"),
        create: through("device", "use"),
        write: through("device", "use"),
    },
};

/** A device's lists, in the order they are placed. */
const list = defineObject(
    {
        name: "list",
        plural: "lists",
        title: t`${plural(argument("count"), { one: "list", other: "lists" })}`,
        scope: device,
        storage: "local",
        fields: { name: field.string() },
        access,
        traits: [orderable({ move: "write" }), trashable({ within: { days: 30 }, by: "write" })],
    },
    (method) => ({ create: method.create() }),
);

/** A device's steps, each open or done, maybe under another. */
const step = defineObject(
    {
        name: "step",
        plural: "steps",
        title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]).default("open"),
            list: field.reference(list, { delete: "keep" }).optional(),
            taskCount: field.rollup("count", "tasks"),
        },
        access,
        traits: [
            nested({
                in: "self",
                optional: true,
                add: "write",
                move: "write",
                delete: "cascade",
            }),
            orderable(),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A device's tasks, each open or done and maybe on a list. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]).default("open"),
            list: field.reference(list, { delete: "keep" }).optional(),
            step: field.reference(step, { delete: "keep" }).optional(),
            points: field.integer().default(1),
        },
        access,
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

test("group by enum", async () => {
    // keep one task open and finish two
    const client = await openClient();
    const tasks = client.$collection(task);
    await tasks.create({ title: "Write", status: "done" }).predicted;
    await tasks.create({ title: "Ship", status: "open" }).predicted;
    await tasks.create({ title: "Plan", status: "done" }).predicted;

    // group them by status, ordered by title within each
    const layout = Layout.of({
        name: "status",
        title: t`By status`,
        display: { kind: "list" },
        groupBy: ["status"],
        orderBy: { title: "asc" },
    });
    const groups = await client.task.groups({ layout });

    expect(titled(groups)).toEqual([
        ["open", ["Ship"]],
        ["done", ["Plan", "Write"]],
    ]);
});

test("group the first rows of each group", async () => {
    // create three open tasks and a finished one
    const client = await openClient();
    const first = await client.task.create({ title: "A" }).predicted;
    await client.task.create({ title: "B" }).predicted;
    await client.task.create({ title: "C" }).predicted;
    await client.task.create({ title: "D", status: "done" }).predicted;

    // follow the first two of each status
    const layout = layoutOf(["status"], { title: "asc" });
    const live = client.task.groups({ layout, limit: 2 }).subscribe();
    onTestFinished(() => live.close());
    const before = titled(await live.read());

    // finish the first task, whose place the third takes
    await client.task.update({ id: first.id, status: "done" }).predicted;
    const finished = titled(await live.read());

    // create a task before the others
    await client.task.create({ title: "0" }).predicted;
    const created = titled(await live.read());
    expect({ before, finished, created }).toEqual({
        before: [
            ["open", ["A", "B"]],
            ["done", ["D"]],
        ],
        finished: [
            ["open", ["B", "C"]],
            ["done", ["A", "D"]],
        ],
        created: [
            ["open", ["0", "B"]],
            ["done", ["A", "D"]],
        ],
    });
});

test("limit groups of a few enums alone", async () => {
    // refuse the first task of each list, as lists have no end
    const client = await openClient();
    const layout = layoutOf(["list"], { title: "asc" });
    expect({
        isLimitable: [[], ["status"], ["list"], ["status", "list"]].map((groupBy) =>
            task.isLimitable(groupBy),
        ),
        refused: await refusal(async () => await client.task.groups({ layout, limit: 1 })),
    }).toEqual({
        isLimitable: [true, true, false, false],
        refused: [
            "BAD_REQUEST",
            "READ_INVALID",
            "read of 'task' is invalid: limits by 'list', beyond a few enums",
        ],
    });
});

test("group the first objects of each group with their trees", async () => {
    // create an open step with steps below, and a finished one whose open step is on a list
    const client = await openClient();
    const create = async (
        title: string,
        parent?: string,
        status: "open" | "done" = "open",
        placed = {},
    ) => {
        const above = parent === undefined ? placed : { ...placed, parent: { id: parent } };

        return (await client.step.create({ title, status, ...above }).predicted).id;
    };
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    const listed = { list: list.reference(inbox.scope, inbox.id) };
    const first = await create("B");
    const middle = await create("D", first);
    await create("C", middle, "done");
    await create("E");
    await create("F", undefined, "done");
    const finished = await create("G", undefined, "done");
    await create("A", finished, "open", listed);

    // follow the first step of each status with the steps above and below it
    const layout: Layout = {
        ...layoutOf(["status"], { list: "asc", title: "asc" }),
        children: "tree",
    };
    const live = client.step
        .groups({ layout, limit: 1, with: { parent: true, list: true } })
        .subscribe();
    onTestFinished(() => live.close());
    const before = titled(await live.read());

    // rename the finished step, which only the open one below it brings
    await client.step.update({ id: finished, title: "Z" }).predicted;
    const after = titled(await live.read());
    expect({ before, after }).toEqual({
        before: [
            ["open", ["A", "B", "D"]],
            ["done", ["C", "G"]],
        ],
        after: [
            ["open", ["A", "B", "D"]],
            ["done", ["C", "Z"]],
        ],
    });
});

test("order limited trees by the type's order and by a count", async () => {
    // create a step with two steps below, one of them with its own and a task
    const client = await openClient();
    const create = async (title: string, parent?: string) =>
        (
            await client.step.create({
                title,
                ...(parent === undefined ? {} : { parent: { id: parent } }),
            }).predicted
        ).id;
    const top = await create("B");
    const middle = await client.step.create({ title: "C", parent: { id: top } }).predicted;
    await create("D", middle.id);
    await create("A", top);
    const chosen = step.reference(middle.scope, middle.id);
    await client.task.create({ title: "T", step: chosen }).predicted;

    // read the first step of each status with its tree, in both orders
    const read = async (orderBy: Layout["orderBy"]) => {
        const { orderBy: _title, ...rest } = layoutOf(["status"], { title: "asc" });
        const layout: Layout = {
            ...rest,
            ...(orderBy === undefined ? {} : { orderBy }),
            children: "tree",
        };

        return titled(await client.step.groups({ layout, limit: 1, with: { parent: true } }));
    };
    const orders = [await read(undefined), await read({ taskCount: "desc", title: "asc" })];
    expect(orders).toEqual([[["open", ["B", "C", "A", "D"]]], [["open", ["C", "B", "D"]]]]);
});

test("tell whether a read holds nothing", async () => {
    // read the tasks by status with every group shown, before the first task and after it
    const client = await openClient();
    const layout = Layout.of({
        name: "status",
        title: t`By status`,
        display: { kind: "board" },
        groupBy: ["status"],
        hasEmptyGroups: true,
        totals: { count: { function: "count" } },
    });
    const queries = [
        client.task.findMany({}).plain,
        client.task.groups({ layout }).plain,
        client.task.totals({ layout }).plain,
    ];
    const read = async () =>
        await Promise.all(queries.map(async (query) => query.isEmpty(await query)));
    const before = await read();
    await client.task.create({ title: "Ship" }).predicted;

    expect({ before, after: await read() }).toEqual({
        before: [true, true, true],
        after: [false, false, false],
    });
});

test("group by reference", async () => {
    // place two lists, a task on the second and one on none
    const client = await openClient();
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    const later = await client.list.create({ name: "Later" }).predicted;
    await client.task.create({ title: "Ship", list: list.reference(later.scope, later.id) })
        .predicted;
    await client.task.create({ title: "Loose" }).predicted;

    // follow the groups by list, empty ones shown, then place a third list
    const layout = Layout.of({
        name: "lists",
        title: t`By list`,
        display: { kind: "board" },
        groupBy: ["list"],
        hasEmptyGroups: true,
        orderBy: { title: "asc" },
    });
    const live = client.task.groups({ layout }).subscribe();
    onTestFinished(() => live.close());
    await live.ready;
    const groups = await live.read();
    const before = titled(groups);

    // title each group: each list by its name, then none
    const context = {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    };
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const titles = groups.map(
        (group) => Choice.group(task, layout, group, context, localization).title,
    );
    const someday = await client.list.create({ name: "Someday" }).predicted;
    const after = titled(await live.read());
    await client.list.delete({ id: later.id }).predicted;
    const trashed = titled(await live.read());

    expect({ titles, before, after, trashed }).toEqual({
        titles: ["Inbox", "Later", "No value"],
        before: [
            [inbox.id, []],
            [later.id, ["Ship"]],
            [null, ["Loose"]],
        ],
        after: [
            [inbox.id, []],
            [later.id, ["Ship"]],
            [someday.id, []],
            [null, ["Loose"]],
        ],
        trashed: [
            [inbox.id, []],
            [someday.id, []],
            [null, ["Ship", "Loose"]],
        ],
    });
});

test("hold back groups while the list of a task is missing", async () => {
    // place a task on a list, and give a source whose lists arrive after its tasks
    const client = await openClient();
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    const reference = list.reference(inbox.scope, inbox.id);
    await client.task.create({ title: "Ship", list: reference }).predicted;
    const lists = new QuerySubject<readonly FindResult[]>();
    const listed: Subscription<readonly FindResult[]> = {
        ready: Promise.resolve(),
        read: async () => [],
        latest: () => lists.latest,
        listen: (observer) => lists.listen(observer),
        close: async () => {},
    };
    const source: ObjectSource = {
        ...client.$source,
        rows: (type, query) => (type === task ? client.$source.rows(type, query) : listed),
    };

    // follow the tasks by list, noting the groups shown
    const layout = Layout.of({
        name: "lists",
        title: t`By list`,
        display: { kind: "list" },
        groupBy: ["list"],
    });
    const collection = ObjectCollection.of(source, task, () => client.$context());
    const live = collection.groups({ layout }).subscribe();
    onTestFinished(() => live.close());
    const seen: unknown[] = [];
    live.listen({
        next: ({ value, isComplete }) => void seen.push([titled(value), isComplete]),
        error: reportError,
        complete: () => undefined,
    });
    const tasks = client.task.findMany({}).subscribe();
    onTestFinished(() => tasks.close());
    await tasks.ready;

    // give no list yet, then the list before its home answers
    const position = await client.$database.log.position();
    lists.next({ value: [], position, isComplete: false });
    lists.next({ value: [inbox], position, isComplete: false });

    expect(seen).toEqual([[[[inbox.id, ["Ship"]]], false]]);
});

test("group inside groups", async () => {
    // place a task on a list, and two without one, one of them done
    const client = await openClient();
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    await client.task.create({ title: "Ship", list: list.reference(inbox.scope, inbox.id) })
        .predicted;
    await client.task.create({ title: "Plan" }).predicted;
    await client.task.create({ title: "Write", status: "done" }).predicted;

    // group them by status, then by list inside each status
    const layout = Layout.of({
        name: "status-list",
        title: t`By status and list`,
        display: { kind: "list" },
        groupBy: ["status", "list"],
        orderBy: { title: "asc" },
    });
    const groups = await client.task.groups({ layout });
    const titles = groups.map((group) => [
        group.key,
        group.groups.map((inner) => [inner.key, inner.rows.map((row) => row.title)]),
    ]);

    expect(titles).toEqual([
        [
            '"open"',
            [
                [`"open"/"${inbox.id}"`, ["Ship"]],
                ['"open"/null', ["Plan"]],
            ],
        ],
        ['"done"', [['"done"/null', ["Write"]]]],
    ]);
});

test("measure ordered objects", async () => {
    // count two lists, which have an order of their own
    const client = await openClient();
    await client.list.create({ name: "Inbox" }).predicted;
    await client.list.create({ name: "Later" }).predicted;
    const measured = await client.list.aggregate({ values: { lists: { function: "count" } } });

    expect(measured).toEqual([{ group: {}, values: { lists: 2 } }]);
});

test("tell a read of another layout apart", async () => {
    // read the tasks by status, then by each layout that groups or orders them otherwise
    const client = await openClient();
    const read = { groupBy: ["status"], orderBy: { points: "asc", title: "asc" } } as const;
    const first = layoutOf(read.groupBy, read.orderBy);
    const others = {
        same: layoutOf(read.groupBy, read.orderBy),
        ungrouped: layoutOf([], { status: "asc", ...read.orderBy }),
        regrouped: layoutOf(["list"], { status: "asc", title: "asc" }),
        nested: layoutOf(["status", "title"], { points: "asc" }),
        reordered: layoutOf(["status"], { title: "asc", points: "asc" }),
    };
    const compared = Object.entries(others).map(([name, layout]) => [
        name,
        client.task.groups({ layout: first }).isSame(client.task.groups({ layout })),
        client.task.totals({ layout: first }).isSame(client.task.totals({ layout })),
    ]);

    // expect the totals to stay the same only in another order
    expect(compared).toEqual([
        ["same", true, true],
        ["ungrouped", false, false],
        ["regrouped", false, false],
        ["nested", false, false],
        ["reordered", false, true],
    ]);
});

test("total groups live", async () => {
    // weigh two open tasks and a done one
    const client = await openClient();
    await client.task.create({ title: "Ship", points: 3 }).predicted;
    await client.task.create({ title: "Plan", points: 2 }).predicted;
    await client.task.create({ title: "Write", status: "done", points: 5 }).predicted;

    // total the points and count the tasks of the layout and of each status, then add a task
    const layout = Layout.of({
        name: "status",
        title: t`By status`,
        display: { kind: "list" },
        groupBy: ["status"],
        totals: { points: { function: "sum", column: "points" }, tasks: { function: "count" } },
    });
    const groups = await client.task.groups({ layout });
    const live = client.task.totals({ layout }).subscribe();
    onTestFinished(() => live.close());
    await live.ready;
    const read = (totals: ObjectTotals) => [
        totals.of(),
        ...groups.map((group) => totals.of(group)),
    ];
    const before = read(await live.read());
    await client.task.create({ title: "Test", points: 1 }).predicted;
    const after = read(await live.read());

    expect({ before, after }).toEqual({
        before: [
            { points: 10, tasks: 3 },
            { points: 5, tasks: 2 },
            { points: 5, tasks: 1 },
        ],
        after: [
            { points: 11, tasks: 4 },
            { points: 6, tasks: 3 },
            { points: 5, tasks: 1 },
        ],
    });
});

test("count each group as its rows are grouped", async () => {
    // place tasks on two lists and on none, then trash a list
    const client = await openClient();
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    const later = await client.list.create({ name: "Later" }).predicted;
    const onInbox = list.reference(inbox.scope, inbox.id);
    const onLater = list.reference(later.scope, later.id);
    await client.task.create({ title: "Ship", list: onInbox }).predicted;
    await client.task.create({ title: "Émile", list: onLater }).predicted;
    await client.task.create({ title: "Edit", status: "done", list: onLater }).predicted;
    await client.task.create({ title: "2 plans" }).predicted;
    await client.list.delete({ id: later.id }).predicted;

    // count by list, by initial, by list and status, and without groups
    const grouped = async (groupBy: readonly string[]) => {
        const layout = Layout.of({
            name: "grouped",
            title: t`Grouped`,
            display: { kind: "list" },
            groupBy,
            hasEmptyGroups: true,
        });
        const groups = await client.task.groups({ layout });
        const totals = await client.task.totals({ layout });
        const walked = groups.flatMap((group) => group.walk());

        return {
            counts: walked.map((group) => [group.key, totals.groupCount(group)]),
            rows: walked.map((group) => [group.key, group.rows.length]),
            whole: totals.count(),
        };
    };
    const inList = JSON.stringify(inbox.id);
    const expected: [string[], [string, number][]][] = [
        [
            ["list"],
            [
                [inList, 1],
                ["null", 3],
            ],
        ],
        [
            ["title"],
            [
                ['"E"', 2],
                ['"S"', 1],
                ['"#"', 1],
            ],
        ],
        [
            ["list", "status"],
            [
                [inList, 1],
                [`${inList}/"open"`, 1],
                [`${inList}/"done"`, 0],
                ["null", 3],
                ['null/"open"', 2],
                ['null/"done"', 1],
            ],
        ],
        [[], [["null", 4]]],
    ];

    for (const [groupBy, counts] of expected) {
        expect(await grouped(groupBy)).toEqual({ counts, rows: counts, whole: 4 });
    }
});

test("measure no group of another layout", async () => {
    // total the open tasks by status, then ask for their groups by title
    const client = await openClient();
    await client.task.create({ title: "Ship", points: 2 }).predicted;
    const byStatus = layoutOf(["status"], {});
    const layout = {
        ...byStatus,
        totals: { points: { function: "sum", column: "points" } },
    } as const;
    const totals = await client.task.totals({ layout });
    const read = async (groupBy: readonly string[]) => {
        const groups = await client.task.groups({ layout: layoutOf(groupBy, {}) });

        return groups
            .flatMap((group) => group.walk())
            .map((group) => [group.key, totals.groupCount(group), totals.value("points", group)]);
    };

    expect([
        await read(["status"]),
        await read(["title"]),
        await read(["title", "status"]),
    ]).toEqual([
        [['"open"', 1, 2]],
        [['"S"', undefined, undefined]],
        [
            ['"S"', undefined, undefined],
            ['"S"/"open"', undefined, undefined],
        ],
    ]);
});

test("count a field's values for a facet", async () => {
    // put two open tasks and a done one on a list, and one done task on none
    const client = await openClient();
    const inbox = await client.list.create({ name: "Inbox" }).predicted;
    const onInbox = list.reference(inbox.scope, inbox.id);
    await client.task.create({ title: "Ship", list: onInbox }).predicted;
    await client.task.create({ title: "Plan", list: onInbox }).predicted;
    await client.task.create({ title: "Write", status: "done", list: onInbox }).predicted;
    await client.task.create({ title: "Test", status: "done" }).predicted;

    // count by status in its order, and by list, its reference stored over several columns
    const layout: Layout = { name: "all", title: t`All tasks`, display: { kind: "list" } };
    const status = await client.task.facet({ layout, name: "status" });
    const lists = await client.task.facet({ layout, name: "list" });

    expect([counted(status), status.total, counted(lists), lists.total]).toEqual([
        [
            ["open", "open", 2],
            ["done", "done", 2],
        ],
        4,
        [
            [null, null, 1],
            [inbox.id, { ...onInbox }, 3],
        ],
        4,
    ]);
});

/** Lay out every task by some groups and an order. */
function layoutOf(groupBy: readonly string[], orderBy: NonNullable<Layout["orderBy"]>): Layout {
    return Layout.of({
        name: "all",
        title: t`All`,
        display: { kind: "list" },
        groupBy,
        orderBy,
    });
}

/** Read a facet's values as their value, stored value and count. */
function counted(facet: ObjectFacet) {
    return facet.values.map(({ value, stored, count }) => [value, stored, count]);
}

/** Read groups as their values and their tasks' titles. */
function titled(groups: readonly ObjectGroup<{ readonly title: string }>[]) {
    return groups.map((group) => [group.value, group.rows.map((row) => row.title)]);
}

/** Open a device's client over a database in memory. */
async function openClient() {
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const id = Identifier.create("device", environment);
    const caller = principal.device.reference(Scope.universe.id, id);
    await DeviceReplica.migrate(database, caller.id, { list, task, step });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { list, task, step },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's own objects call no server")),
    });
    onTestFinished(() => client.$close());

    return client;
}
