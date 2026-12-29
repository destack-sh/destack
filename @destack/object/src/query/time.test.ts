import { principal, through } from "@destack/access";
import { Moment, now } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, TimeZone } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ObjectRemote, Subscription } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { ObjectError } from "../error/index.ts";
import { field } from "../field/field.ts";
import { device } from "../object/device.ts";
import { defineObject } from "../object/index.ts";
import { testSimulation } from "../test/index.ts";
import { QueryTime } from "./time.ts";

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** Projects with the time they start at. */
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
    scope: device,
    storage: "local",
    fields: { startsAt: field.time().optional() },
    access: { permissions: { read: through("device", "use") } },
});

/** Tasks with the time they start at and the day they are due on. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: device,
        storage: "local",
        fields: {
            title: field.string(),
            startsAt: field.time().optional(),
            dueOn: field.date().optional(),
            project: field.reference(project).optional(),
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
        create: method.create(),
    }),
);

test("add a task to an open list as its time comes", async () => {
    // follow the started tasks, and those yet to start
    const { client, simulation, at } = await openClient();
    await client.task.create({ title: "Plan", startsAt: at(1) }).predicted;
    await client.task.create({ title: "Ship", startsAt: at(2) }).predicted;
    const started = titles(
        client.task
            .findMany({ where: { startsAt: { lte: now } }, orderBy: { title: "asc" } })
            .subscribe(),
    );
    const upcoming = titles(
        client.task
            .findMany({ where: { startsAt: { gt: now } }, orderBy: { title: "asc" } })
            .subscribe(),
    );

    // move the time, then the start of the last task
    const seen = [[await started.next(0), await upcoming.next(2)]];
    await simulation.jump(at(1));
    seen.push([await started.next(1), await upcoming.next(1)]);
    await client.task.create({ title: "Test", startsAt: at(0.5) }).predicted;
    seen.push([await upcoming.next(2)]);
    await simulation.jump(at(0.5));
    seen.push([await started.next(2), await upcoming.next(1)]);

    expect(seen).toEqual([
        [[], ["Plan", "Ship"]],
        [["Plan"], ["Ship"]],
        [["Ship", "Test"]],
        [["Plan", "Test"], ["Ship"]],
    ]);
});

test("add a task to an open list as its day passes", async () => {
    // follow the tasks due before today
    const { client, simulation, environment, at } = await openClient();
    const today = TimeZone.date(environment.timeZone, environment.clock.now());
    await client.task.create({ title: "Plan", dueOn: today }).predicted;
    const overdue = titles(
        client.task.findMany({ where: { dueOn: { lt: now.date() } } }).subscribe(),
    );
    const before = await overdue.next(0);
    await simulation.jump(at(24));

    expect({ before, after: await overdue.next(1) }).toEqual({ before: [], after: ["Plan"] });
});

test("read an open list again once for many tasks of one time", async () => {
    // start many tasks at one time, counting the lists read
    const { client, simulation, at } = await openClient();
    const startsAt = at(1);
    for (let index = 0; index < 50; index++) {
        await client.task.create({ title: `Task ${String(index)}`, startsAt }).predicted;
    }
    const started = titles(client.task.findMany({ where: { startsAt: { lte: now } } }).subscribe());
    await started.next(0);
    await simulation.jump(at(1));
    await started.next(50);
    await simulation.jump(at(1));

    expect(started.lengths).toEqual([0, 50]);
});

test("look for the next time among the tasks the list may show", async () => {
    // follow a list with conditions beside its time, one of them with a time
    const { client, environment } = await openClient();
    const asked = vi.spyOn(client.$source, "rows");
    const moment = Moment.of(environment);
    const where = {
        title: "Plan",
        startsAt: { lte: now },
        OR: [{ dueOn: { isNull: true } }, { dueOn: { gte: now.date() } }],
    };
    const [time] = QueryTime.exact(task, { where });
    const next = present(time, "the time").follow(client.$source, task, { where }, moment);
    onTestFinished(() => next.close());

    expect(asked.mock.calls).toEqual([
        [
            task,
            {
                where: { title: "Plan", startsAt: { gt: moment.now } },
                orderBy: { startsAt: "asc" },
                limit: 1,
            },
        ],
    ]);
});

test("read the time a query was bound at, for the same query alone", () => {
    // bind a query with two exact times and a day
    const moment = { now: Date.UTC(2026, 11, 29, 12), timeZone: "UTC" };
    const where = {
        startsAt: { lte: now, gt: now.minus({ hours: 1 }) },
        dueOn: { gte: now.date() },
    };
    const since = (bound: object, at = moment) =>
        QueryTime.since(QueryTime.days({ where }, at), { where: bound });
    const { where: bound } = QueryTime.bind({ where }, moment);
    const { lte, gt } = { lte: moment.now, gt: moment.now - HOUR };

    // expect the time for the query itself, none for another title, day or distance
    const tomorrow = { ...moment, now: moment.now + 24 * HOUR };
    expect({
        same: since(bound),
        condition: since({ ...bound, title: "Plan" }),
        day: since(bound, tomorrow),
        distance: since({ ...bound, startsAt: { lte, gt: gt - 1 } }),
        untimed: QueryTime.since({ where: {} }, { where: {} }),
    }).toEqual({
        same: moment.now,
        condition: undefined,
        day: undefined,
        distance: undefined,
        untimed: undefined,
    });
});

test("refuse a live time of a relation beside the same time of a field", async () => {
    // compare the start of a task and of its project
    const { client } = await openClient();
    const where = { startsAt: { lte: now }, project: { startsAt: { lte: now } } };

    expect(() => client.task.findMany({ where }).subscribe()).toThrow(
        ObjectError.of(
            "READ_INVALID",
            "live read of 'task' is invalid: compares now outside a field's lt, lte, gt or gte",
        ),
    );
});

/** Open a device's client of its tasks over a simulated clock. */
async function openClient() {
    const simulation = testSimulation();
    const environment = simulation.environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const caller = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", environment),
    );
    await DeviceReplica.migrate(database, caller.id, { project, task });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { project, task },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's own objects call no server")),
    });
    onTestFinished(() => client.$close());

    return {
        client,
        simulation,
        environment,
        at: (hours: number) => environment.clock.now() + hours * HOUR,
    };
}

/** Follow the titles of a list, waiting for each length it takes. */
function titles(live: Subscription<readonly { readonly title: string }[]>) {
    // keep each length the list takes
    const lengths: number[] = [];
    const values = Subscription.values(live, new AbortController().signal);
    onTestFinished(() => live.close());

    return {
        lengths,
        next: async (length: number) => {
            // read each change until the list has the length
            for (;;) {
                const result = await values.next();
                const rows = present(result.done === true ? undefined : result.value, "a list");
                if (lengths.at(-1) !== rows.length) {
                    lengths.push(rows.length);
                }
                if (rows.length === length) {
                    return rows.map((row) => row.title);
                }
            }
        },
    };
}
