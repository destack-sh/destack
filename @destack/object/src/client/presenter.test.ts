import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ObjectRemote } from "./index.ts";
import { DeviceReplica } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { device } from "../object/device.ts";
import { Choice } from "../presentation/choice.ts";
import { ObjectFacet } from "../presentation/facet.ts";
import { ObjectTotals } from "../presentation/totals.ts";
import { ObjectGroup, type ObjectView } from "../presentation/view.ts";
import { orderable, trashable } from "../trait/index.ts";
import { testSimulation } from "../test/index.ts";

/** The permissions of a device's own objects. */
const access = {
    permissions: {
        read: through("device", "use"),
        create: through("device", "use"),
        update: through("device", "use"),
    },
};

/** A device's lists, in the order they are placed. */
const list = defineObject(
    {
        name: "list",
        plural: "lists",
        title: t`${plural(argument("count"), { one: "List", other: "Lists" })}`,
        scope: device,
        storage: "local",
        fields: { name: field.string() },
        access,
        traits: [orderable({ move: "update" }), trashable({ within: { days: 30 }, by: "update" })],
    },
    (method) => ({ create: method.create("create") }),
);

/** A device's tasks, each open or done and maybe on a list. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            status: field.enum(["open", "done"]).default("open"),
            list: field.reference(list, { delete: "keep" }).optional(),
            points: field.integer().default(1),
        },
        access,
    },
    (method) => ({ create: method.create("create") }),
);

test("group by enum", async () => {
    // keep one task open and finish two
    const client = await openClient();
    const tasks = client.$collection(task);
    await tasks.create({ title: "Write", status: "done" }).predicted;
    await tasks.create({ title: "Ship", status: "open" }).predicted;
    await tasks.create({ title: "Plan", status: "done" }).predicted;

    // group them by status, ordered by title within each
    const view: ObjectView = {
        name: "status",
        title: t`By status`,
        layout: { kind: "list" },
        groupBy: ["status"],
        orderBy: { title: "asc" },
    };
    const groups = await client.task.groups({ view });

    expect(titled(groups)).toEqual([
        ["open", ["Ship"]],
        ["done", ["Plan", "Write"]],
    ]);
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
    const view: ObjectView = {
        name: "lists",
        title: t`By list`,
        layout: { kind: "board" },
        groupBy: ["list"],
        hasEmptyGroups: true,
        orderBy: { title: "asc" },
    };
    const live = client.task.groups({ view }).subscribe();
    onTestFinished(() => live.close());
    await live.ready;
    const groups = await live.read();
    const before = titled(groups);

    // title each group: none, then each list by its name
    const context = {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    };
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const titles = groups.map(
        (group) => Choice.group(task, view, group, context, localization).title,
    );
    const someday = await client.list.create({ name: "Someday" }).predicted;
    const after = titled(await live.read());
    await client.list.delete({ id: later.id }).predicted;
    const trashed = titled(await live.read());

    expect({ titles, before, after, trashed }).toEqual({
        titles: ["No value", "Inbox", "Later"],
        before: [
            [null, ["Loose"]],
            [inbox.id, []],
            [later.id, ["Ship"]],
        ],
        after: [
            [null, ["Loose"]],
            [inbox.id, []],
            [later.id, ["Ship"]],
            [someday.id, []],
        ],
        trashed: [
            [null, ["Loose", "Ship"]],
            [inbox.id, []],
            [someday.id, []],
        ],
    });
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
    const view: ObjectView = {
        name: "status-list",
        title: t`By status and list`,
        layout: { kind: "list" },
        groupBy: ["status", "list"],
        orderBy: { title: "asc" },
    };
    const groups = await client.task.groups({ view });
    const nested = groups.map((group) => [
        group.key,
        group.groups.map((inner) => [inner.key, inner.rows.map((row) => row.title)]),
    ]);

    expect(nested).toEqual([
        [
            '"open"',
            [
                ['"open"/null', ["Plan"]],
                [`"open"/"${inbox.id}"`, ["Ship"]],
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

test("total groups live", async () => {
    // weigh two open tasks and a done one
    const client = await openClient();
    await client.task.create({ title: "Ship", points: 3 }).predicted;
    await client.task.create({ title: "Plan", points: 2 }).predicted;
    await client.task.create({ title: "Write", status: "done", points: 5 }).predicted;

    // total the points and count the tasks of the view and of each status, then add a task
    const view: ObjectView = {
        name: "status",
        title: t`By status`,
        layout: { kind: "list" },
        groupBy: ["status"],
        totals: { points: { function: "sum", column: "points" }, tasks: { function: "count" } },
    };
    const groups = await client.task.groups({ view });
    const live = client.task.totals({ view }).subscribe();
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
    const view: ObjectView = { name: "all", title: t`All tasks`, layout: { kind: "list" } };
    const status = await client.task.facet({ view, name: "status" });
    const lists = await client.task.facet({ view, name: "list" });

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
    await DeviceReplica.migrate(database, caller.id, { list, task });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { list, task },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's own objects call no server")),
    });
    onTestFinished(() => client.$close());

    return client;
}
