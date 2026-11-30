import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { argument, plural, t } from "@destack/locale";
import { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ObjectRemote } from "./index.ts";
import { ObjectClient } from "../device/index.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { device } from "../object/device.ts";
import type { ObjectGroup, ObjectView } from "../presentation/view.ts";
import { orderable, recoverable } from "../trait/index.ts";
import { testSimulation } from "../test/index.ts";

/** The moment the views' times are bound at. */
const MOMENT = { now: 0, timeZone: "UTC" };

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
        traits: [
            orderable({ move: "update" }),
            recoverable({ within: { days: 30 }, by: "update" }),
        ],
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
        },
        access,
    },
    (method) => ({ create: method.create("create") }),
);

test("group a view's objects by an enum in its declared order, hiding the empty groups", async () => {
    // keep one task open and finish two
    const client = await openClient();
    const tasks = client.mutate(task);
    await tasks.create({ title: "Write", status: "done" }).predicted;
    await tasks.create({ title: "Ship", status: "open" }).predicted;
    await tasks.create({ title: "Plan", status: "done" }).predicted;

    // group them by status, ordered by title within each
    const view: ObjectView = {
        name: "status",
        title: t`By status`,
        layout: { kind: "list" },
        groupBy: "status",
        orderBy: { title: "asc" },
    };
    const groups = await client.query.task.viewed(view, MOMENT).groups();

    expect(titled(groups)).toEqual([
        ["open", ["Ship"]],
        ["done", ["Plan", "Write"]],
    ]);
});

test("group a view's objects by a reference in its objects' order, live, those on none or a trashed one first", async () => {
    // place two lists, a task on the second and one on none
    const client = await openClient();
    const inbox = await client.mutate(list).create({ name: "Inbox" }).predicted;
    const later = await client.mutate(list).create({ name: "Later" }).predicted;
    await client.mutate(task).create({ title: "Ship", list: list.reference(later.scope, later.id) })
        .predicted;
    await client.mutate(task).create({ title: "Loose" }).predicted;

    // follow the groups by list, empty ones shown, then place a third list
    const view: ObjectView = {
        name: "lists",
        title: t`By list`,
        layout: { kind: "board" },
        groupBy: "list",
        hasEmptyGroups: true,
        orderBy: { title: "asc" },
    };
    const live = client.query.task.viewed(view, MOMENT).groups().subscribe();
    onTestFinished(() => live.close());
    await live.ready;
    const before = titled(await live.read());
    const someday = await client.mutate(list).create({ name: "Someday" }).predicted;
    const after = titled(await live.read());
    await client.mutate(list).delete({ id: later.id }).predicted;
    const trashed = titled(await live.read());

    expect({ before, after, trashed }).toEqual({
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
    const client = await ObjectClient.open({
        environment,
        database,
        objects: { list, task },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's own objects call no server")),
    });
    onTestFinished(() => client.close());

    return client;
}
