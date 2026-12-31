import { DatabaseConnection } from "../database/connection.ts";
import { DatabaseError } from "../error/index.ts";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import {
    Condition,
    defineRelations,
    defineTable,
    eq,
    json,
    inArray,
    integer,
    type Table,
    text,
    lock,
    sql,
    uniqueIndex,
} from "../index.ts";
import { Composite } from "../table/composite.ts";
import { schema } from "@destack/schema";
import type { Projection } from "../database.ts";
import { TestDatabase } from "../test/index.ts";
import { planOf } from "../test/plan.ts";
import { testSimulation } from "@destack/test/world";
import { testHost } from "@destack/test/host";
import { canonicalize, nth, found, PlainDate, TimeZone } from "@destack/schema";
import { ControlLoop, type Controller, type Cursor, type Watch } from "./control.ts";
import { now } from "../query/now.ts";
import { render } from "../sql/index.ts";
import type { Watermark } from "../log/index.ts";
import { waitAborted, yieldToEventLoop, TaskGroup } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import { TestTelemetry } from "@destack/telemetry/test";

/** The jobs a controller reconciles: open ones, each due at a time. */
const job = defineTable(
    "controller_job",
    {
        /** The job's name. */
        id: text("id").primaryKey(),
        /** The space with the job. */
        scope: text("scope").notNull(),
        /** Whether the job is open or done. */
        status: text("status").notNull(),
        /** When the job is due, in UTC epoch milliseconds. */
        dueAt: integer("due_at").notNull(),
    },
    { log: {} },
);

/** Reminders a controller reconciles: open ones, each due on a day. */
const reminder = defineTable(
    "controller_reminder",
    {
        /** The reminder's name. */
        id: text("id").primaryKey(),
        /** The space with the reminder. */
        scope: text("scope").notNull(),
        /** Whether the reminder is open or done. */
        status: text("status").notNull(),
        /** The day the reminder is due, written YYYY-MM-DD. */
        dueOn: text("due_on").notNull(),
    },
    { log: {} },
);

/** The jobs one burst of a synchronous database reconciles, unlogged. */
const queuedJob = defineTable("controller_queued_job", {
    /** The job's name. */
    id: text("id").primaryKey(),
    /** Whether the job is open. */
    status: text("status").notNull(),
});

/** The changes a cursor takes at one instant in a test, past the passes a key may run at one. */
const BUSY_CHANGES = 120;

/** The keys one burst reconciles. */
const BURST_KEYS = 20;

/** The reads each reconciliation makes, which a synchronous database answers without yielding. */
const BURST_READS = 20;

/** The synchronous work each reconciliation does beside its reads, such as decoding, in ms. */
const BURST_WORK_MILLISECONDS = 2;

/** The interval of the timer that probes the event loop, in milliseconds. */
const PROBE_MILLISECONDS = 1;

/** The jobs table defined anew, as a module loaded again defines it. */
const reloadedJob = defineTable(
    "controller_job",
    {
        /** The job's name. */
        id: text("id").primaryKey(),
        /** The space with the job. */
        scope: text("scope").notNull(),
        /** Whether the job is open or done. */
        status: text("status").notNull(),
        /** When the job is due, in UTC epoch milliseconds. */
        dueAt: integer("due_at").notNull(),
    },
    { log: {} },
);

/** Logged notes whose changes select the jobs of their space. */
const note = defineTable(
    "controller_note",
    {
        /** The note's name. */
        id: text("id").primaryKey(),
        /** The space with the note. */
        scope: text("scope").notNull(),
    },
    { log: {} },
);

/** Messages about jobs, found by their job. */
const message = defineTable(
    "controller_message",
    {
        /** The message's name. */
        id: text("id").primaryKey(),
        /** The job it is about. */
        job: text("job").notNull(),
        /** Whether the message is sent. */
        text: text("text").notNull(),
    },
    { log: {}, constraints: (table) => [uniqueIndex("controller_message_job").on(table.job)] },
);

/** Logged orders, an update leaving their generation being status. */
const order = defineTable(
    "controller_order",
    {
        /** The order's name. */
        id: text("id").primaryKey(),
        /** The space with the order. */
        scope: text("scope").notNull(),
        /** The count of the order's desired state's changes. */
        generation: integer("generation").notNull(),
        /** The order's observed state. */
        state: text("state").notNull(),
    },
    { log: { generation: "generation" } },
);

/** Unlogged tickets a controller reads. */
const ticket = defineTable("controller_ticket", {
    /** The ticket's name. */
    id: text("id").primaryKey(),
    /** Whether the ticket is open. */
    status: text("status").notNull(),
});

/** A logged report of conditions. */
const report = defineTable(
    "controller_report",
    {
        /** The report's name. */
        id: text("id").primaryKey(),
        /** The space with the report. */
        scope: text("scope").notNull(),
        /** The conditions, by controller. */
        conditions: json("conditions", schema.record(schema.string(), schema.string())).notNull(),
    },
    { log: {} },
);

/** A job waiting for a note its stored condition matches. */
const waiter = defineTable(
    "controller_waiter",
    {
        /** The waiter's name. */
        id: text("id").primaryKey(),
        /** The space with the waiter. */
        scope: text("scope").notNull(),
        /** The condition a note it waits for matches. */
        condition: json("condition", Condition.schema).notNull(),
    },
    { log: {} },
);

/** A logged pointer to a note, its target a composite of the note's scope and identifier. */
const pointer = defineTable(
    "controller_pointer",
    {
        /** The pointer's name. */
        id: text("id").primaryKey(),
        /** The space with the pointer. */
        scope: text("scope").notNull(),
        /** The linked note's space. */
        targetScope: text("target_scope"),
        /** The linked note's name. */
        targetId: text("target_id"),
    },
    {
        log: {},
        composites: {
            target: new Composite({
                schema: schema.object({ scope: schema.string(), id: schema.string() }),
                parts: { scope: "targetScope", id: "targetId" },
                key: "id",
            }),
        },
    },
);

/** A challenge deleted once its expiry passes. */
const challenge = defineTable(
    "controller_challenge",
    {
        /** The challenge's name. */
        id: text("id").primaryKey(),
        /** When the challenge expires. */
        expiresAt: integer("expires_at").notNull(),
    },
    { expiry: "expiresAt" },
);

/** How many notes a test commits one at a time. */
const NOTE_COMMITS = 20;

/** Refuse a pass with a declared failure, which the loop leaves to the key's next change. */
function refuse(): Promise<never> {
    return Promise.reject(Failure.error(Failure.http("FORBIDDEN", "refused")));
}

/** Take the failures the loop captured, as each failed key and its message. */
function takeFailures(telemetry: TestTelemetry): string[] {
    const failures = telemetry
        .records()
        .filter((record) => record.event === "exception")
        .map(
            (record) =>
                `${String(record.attributes["destack.key"])}: ${String(record.attributes["exception.message"])}`,
        );
    telemetry.take();

    return failures;
}

/** Run a world until a read equals the expected value, then assert it whole. */
async function waitEqual<Value>(simulation: Simulation, read: () => Value, expected: Value) {
    await simulation.until(() => canonicalize(read()) === canonicalize(expected));
    expect(read()).toEqual(expected);
}

/** Open a world's database with jobs and locks, and a helper writing jobs. */
async function openJobs(simulation: Simulation, tables: readonly Table[] = [job, note, lock]) {
    // read the world's telemetry, refusing failures the test does not take at its end
    const world = simulation.environment("test");
    const recorded = simulation.telemetry;
    const telemetry = TestTelemetry.of(recorded);
    onTestFinished(() => telemetry[Symbol.dispose]());

    // open the database in the world
    const storage = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const write = (rows: readonly { id: string; status: string; dueAt: number }[]) =>
        database.transaction((transaction) =>
            transaction
                .insert(job)
                .values(rows.map((row) => ({ ...row, scope: "space" })))
                .execute(),
        );

    return { storage, database, write, world, recorded, telemetry };
}

/** Describe a controller of open jobs that records each it reconciles. */
function recording(reconciled: string[]): Controller<typeof job> {
    return {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
}

/** Fail a database's next transaction, before it runs or once it committed. */
function failNext(database: DatabaseConnection, when: "before" | "after"): void {
    const transact = database.transaction.bind(database);
    database.transaction = async (run, options) => {
        // run only this one otherwise
        database.transaction = transact;
        if (when === "after") {
            await transact(run, options);
        }
        throw new Error("the connection was lost");
    };
}

/** Run a loop until the test ends. */
function running(loop: ControlLoop): void {
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
}

test("reconcile pending rows", async () => {
    // record an open job, a done one and a refused one
    await using simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values([
                { id: "open", scope: "space", status: "open", dueAt: 0 },
                { id: "done", scope: "space", status: "done", dueAt: 0 },
            ])
            .execute(),
    );

    // close each reconciled job, refusing "refused" once
    const reconciled: string[] = [];
    let isRefusing = true;
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const row = nth(rows, 0);
            reconciled.push(row.id);
            if (row.id === "refused" && isRefusing) {
                isRefusing = false;
                throw Failure.error(Failure.http("PRECONDITION_FAILED", "refused"));
            }
            await database.transaction((transaction) =>
                transaction.update(job).set({ status: "done" }).where(eq(job.id, row.id)).execute(),
            );
        },
    };
    running(
        new ControlLoop(database, [{ projections: [], controllers: [controller], cursors: [] }]),
    );

    // reconcile the listed job, then the written ones entering pending
    await waitEqual(simulation, () => reconciled, ["open"]);
    await write([
        { id: "later", status: "open", dueAt: 0 },
        { id: "refused", status: "open", dueAt: 0 },
    ]);
    await waitEqual(simulation, () => reconciled.toSorted(), ["later", "open", "refused"]);

    // reconcile the refused job again on its next change
    await database.transaction((transaction) =>
        transaction.update(job).set({ dueAt: 1 }).where(eq(job.id, "refused")).execute(),
    );
    await waitEqual(simulation, () => reconciled.toSorted(), [
        "later",
        "open",
        "refused",
        "refused",
    ]);

    // capture the refusal once, in db's scope, with its key
    const keys = telemetry
        .records()
        .filter((record) => record.event === "exception")
        .map((record) => record.attributes["destack.key"]);
    expect([keys, telemetry.take()]).toEqual([
        ['{"id":"refused"}'],
        [{ scope: "@destack/db", name: "FamilyError", message: "refused" }],
    ]);
});

test("pass a change's watermarks", async () => {
    // note each pass's watermarks
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "listed", status: "open", dueAt: 0 }]);
    const passes: (readonly Watermark[])[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (_rows, reconciliation) => {
            passes.push(reconciliation.after);
        },
    };
    running(
        new ControlLoop(database, [{ projections: [], controllers: [controller], cursors: [] }]),
    );

    // open a job after a watermark
    await waitEqual(simulation, () => passes, [[]]);
    const watermark = { scope: "universe", log: "log", epoch: "epoch", sequence: 4 };
    await database.transaction(async (transaction) => {
        await transaction
            .insert(job)
            .values({ id: "open", scope: "space", status: "open", dueAt: 0 })
            .execute();
        transaction.log.attribute(null, [watermark]);
    });
    await waitEqual(simulation, () => passes, [[], [watermark]]);
});

test("report why keys are due", async () => {
    // record a job open at the start
    await using simulation = testSimulation();
    const { database, write, recorded } = await openJobs(simulation);
    await write([{ id: "listed", status: "open", dueAt: 0 }]);

    // close each reconciled job
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const row = nth(rows, 0);
            reconciled.push(row.id);
            await database.transaction((transaction) =>
                transaction.update(job).set({ status: "done" }).where(eq(job.id, row.id)).execute(),
            );
        },
    };
    running(
        new ControlLoop(
            database,
            [{ projections: [], controllers: [controller], cursors: [] }],
            {},
        ),
    );

    // open another job once the listed one is reconciled
    await waitEqual(simulation, () => reconciled, ["listed"]);
    await write([{ id: "written", status: "open", dueAt: 0 }]);
    await waitEqual(simulation, () => reconciled, ["listed", "written"]);

    // run the listed job by the start's listing, and the written one by its change, linked to its transaction's span
    const names = new Map(recorded.spans.map((span) => [span.spanContext().spanId, span.name]));
    const passes = recorded.spans
        .filter((span) => span.name === "destack.controller.pass")
        .map((span) => [
            span.attributes["destack.key"],
            span.attributes["destack.wake.kind"],
            span.links.map((link) => [
                names.get(link.context.spanId),
                link.attributes?.["db.collection.name"],
            ]),
        ]);
    expect(passes).toEqual([
        ['{"id":"listed"}', "start", []],
        [
            '{"id":"written"}',
            "change",
            [["destack.transaction.run", "destack__db__controller_job"]],
        ],
    ]);
});

test("trace a loop apart from its starter", async () => {
    // start a loop within a span that ends at once
    const simulation = testSimulation();
    const { database, write, world, recorded } = await openJobs(simulation);
    const reconciled: string[] = [];
    const loop = new ControlLoop(database, [
        {
            controllers: [
                {
                    name: "jobs",
                    table: job,
                    when: { status: "open" },
                    reconcile: async (rows) => {
                        reconciled.push(nth(rows, 0).id);
                    },
                } satisfies Controller<typeof job>,
            ],
            projections: [],
            cursors: [],
        },
    ]);
    const scope = TelemetryScope.of(import.meta.destack.package, world.telemetry);
    await scope.span("test.start", {}, async () => running(loop));

    // select two batches after it ended
    await loop.idle();
    await write([{ id: "first", status: "open", dueAt: 0 }]);
    await waitEqual(simulation, () => reconciled, ["first"]);
    await write([{ id: "second", status: "open", dueAt: 0 }]);
    await waitEqual(simulation, () => reconciled, ["first", "second"]);

    // expect a trace of its own for each batch
    const traces = Map.groupBy(recorded.spans, (span) => span.spanContext().traceId);
    const started = [...traces.values()]
        .map((spans) => spans.map((span) => span.name))
        .filter((names) => names.includes("test.start"));
    expect(started).toEqual([["test.start"]]);
    const selecting = [...traces.values()].map(
        (spans) => spans.filter((span) => span.name === "destack.controller.select").length,
    );
    expect(selecting.filter((count) => count > 0)).toEqual([1, 1]);
});

test("reconcile when time comes due", async () => {
    // record jobs due later, one already due, and a done one never due
    const simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const clock = simulation.clock;
    const started = clock.now();
    await write([
        { id: "due", status: "open", dueAt: started },
        { id: "soon", status: "open", dueAt: started + 50 },
        { id: "later", status: "open", dueAt: started + 80 },
    ]);

    // reconcile the open jobs due now, closing each
    const reconciled: [string, number][] = [];
    const alarms: (number | null)[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push([row.id, clock.now() - started]);
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarms.push(at - started);
                },
                deleteAlarm: async () => {
                    alarms.push(null);
                },
            },
        },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // run the due job, then each later one at its time, and clear the alarm once none waits
    await loop.idle();
    await simulation.jump(started + 50);
    await loop.idle();
    await simulation.jump(started + 80);
    await loop.idle();
    await tasks.close();
    expect({ reconciled, alarms }).toEqual({
        reconciled: [
            ["due", 0],
            ["soon", 50],
            ["later", 80],
        ],
        alarms: [0, 50, 80, null],
    });
});

test("set the alarm once every controller is listed", async () => {
    // record a job due later
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const started = simulation.clock.now();
    await write([{ id: "later", status: "open", dueAt: started + 60_000 }]);

    // list it before a projection that reads its keys in several steps and is due at once
    const alarms: (number | null)[] = [];
    const later: Controller<typeof job> = {
        name: "later",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async () => {},
    };
    const scopes: Projection = {
        name: "scopes",
        key: "scope",
        reads: [{ table: job, fields: ["scope"], on: { scope: "scope" } }],
        all: Array.from({ length: 8 }, () => ({ table: job, column: "scope" })),
        result: "process",
        project: async () => {},
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [scopes], controllers: [later], cursors: [] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarms.push(at - started);
                },
                deleteAlarm: async () => {
                    alarms.push(null);
                },
            },
        },
    );
    running(loop);

    // set the alarm to the projection's key first, then to the later job
    await loop.idle();
    expect(alarms).toEqual([0, 60_000]);
});

test("set the alarm to the next due key beside a synced follow", async () => {
    // record a followed job and one due later
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const { clock } = simulation;
    const started = clock.now();
    await write([
        { id: "followed", status: "pending", dueAt: started },
        { id: "later", status: "open", dueAt: started + 60_000 },
    ]);

    // follow the one until stopped, and close the other as it comes due
    const reconciled: [string, number][] = [];
    const alarms: (number | null)[] = [];
    const followed: Controller<typeof job> = {
        name: "followed",
        table: job,
        when: { status: "pending" },
        follow: async (_rows, { signal, synced }) => {
            synced();
            await waitAborted(signal);
        },
    };
    const due: Controller<typeof job> = {
        name: "due",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push([row.id, clock.now() - started]);
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [followed, due], cursors: [] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarms.push(at - started);
                },
                deleteAlarm: async () => {
                    alarms.push(null);
                },
            },
        },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // set the alarm to the later job once the follow synced, also after its row changed
    await loop.idle();
    await database.transaction((transaction) =>
        transaction
            .update(job)
            .set({ dueAt: started + 1 })
            .where(eq(job.id, "followed"))
            .execute(),
    );
    await loop.idle();

    // close the later job at its time, and clear the alarm once none waits
    await simulation.jump(started + 60_000);
    await loop.idle();
    await tasks.close();
    expect({ reconciled, alarms }).toEqual({
        reconciled: [["later", 60_000]],
        alarms: [0, 60_000, 0, 60_000, null],
    });
});

test("reconcile each key once as its time comes due", async () => {
    // record jobs due at different times
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const started = simulation.clock.now();
    await write([
        { id: "first", status: "open", dueAt: started },
        { id: "second", status: "open", dueAt: started + 50 },
        { id: "third", status: "open", dueAt: started + 80 },
    ]);

    // leave each due job open, as a controller telling of overdue jobs does
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async (rows) => {
            reconciled.push(...rows.map((row) => row.id));
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // pass each job as it comes due, and one again once it changes
    const passes: string[][] = [];
    const settle = async () => {
        await loop.idle();
        passes.push(reconciled.splice(0));
    };
    await settle();
    await simulation.jump(started + 50);
    await settle();
    await database.transaction((transaction) =>
        transaction
            .update(job)
            .set({ dueAt: started + 10 })
            .where(eq(job.id, "first"))
            .execute(),
    );
    await settle();
    await simulation.jump(started + 80);
    await settle();
    await tasks.close();
    expect(passes).toEqual([["first"], ["second"], ["first"], ["third"]]);
});

test("reconcile keys due at one time in the order they were enqueued", async () => {
    // reconcile one open job at a time
    const simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push(row.id);
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);
    await loop.idle();

    // open jobs due at once, in no order of their names
    const names = ["delta", "alpha", "golf", "charlie", "foxtrot", "bravo", "echo"];
    await write(names.map((id) => ({ id, status: "open", dueAt: simulation.clock.now() })));
    await loop.idle();

    expect(reconciled).toEqual(names);
});

test("reconcile when a date comes due", async () => {
    // record reminders due today, tomorrow and the day after, in UTC as the loop reads days
    const simulation = testSimulation();
    const { database } = await openJobs(simulation, [reminder, lock]);
    const clock = simulation.clock;
    const started = clock.now();
    const day = (days: number) => PlainDate.add(TimeZone.date("UTC", started), { days });
    const midnight = (days: number) => TimeZone.instant("UTC", day(days), "00:00") - started;
    await database.transaction((transaction) =>
        transaction
            .insert(reminder)
            .values(
                [0, 1, 2].map((days) => ({
                    id: day(days),
                    scope: "space",
                    status: "open",
                    dueOn: day(days),
                })),
            )
            .execute(),
    );

    // reconcile the open reminders due today, closing each
    const reconciled: [string, number][] = [];
    const alarms: (number | null)[] = [];
    const controller: Controller<typeof reminder> = {
        name: "reminder",
        table: reminder,
        when: { status: "open", dueOn: { lte: now.date() } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push([row.id, clock.now() - started]);
                await database.transaction((transaction) =>
                    transaction
                        .update(reminder)
                        .set({ status: "done" })
                        .where(eq(reminder.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarms.push(at - started);
                },
                deleteAlarm: async () => {
                    alarms.push(null);
                },
            },
        },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // run today's reminder, then each later one at its day's midnight
    await loop.idle();
    await simulation.jump(started + midnight(1));
    await loop.idle();
    await simulation.jump(started + midnight(2));
    await loop.idle();
    await tasks.close();
    expect({ reconciled, alarms }).toEqual({
        reconciled: [
            [day(0), 0],
            [day(1), midnight(1)],
            [day(2), midnight(2)],
        ],
        alarms: [0, midnight(1), midnight(2), null],
    });
});

test("reconcile ungrouped rows together", async () => {
    // record two open jobs before the start
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([
        { id: "first", status: "open", dueAt: 0 },
        { id: "second", status: "open", dueAt: 0 },
    ]);

    // close every open job in one reconciliation
    const batches: string[][] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        by: [],
        reconcile: async (rows) => {
            batches.push(rows.map((row) => row.id).toSorted());
            await database.transaction((transaction) =>
                transaction
                    .update(job)
                    .set({ status: "done" })
                    .where(
                        inArray(
                            job.id,
                            rows.map((row) => row.id),
                        ),
                    )
                    .execute(),
            );
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);

    // take both at the start, then a later one alone
    await loop.idle();
    await write([{ id: "third", status: "open", dueAt: 0 }]);
    await waitEqual(simulation, () => batches, [["first", "second"], ["third"]]);
});

test("compare microsecond windows", async () => {
    // record jobs due in microseconds, one past the window and one inside it
    const simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const clock = simulation.clock;
    const started = clock.now();
    await write([
        { id: "old", status: "open", dueAt: (started - 100) * 1000 },
        { id: "young", status: "open", dueAt: (started - 40) * 1000 + 1 },
    ]);

    // close each job once it is 60 milliseconds old
    const reconciled: [string, number][] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open", dueAt: { lte: now.microseconds().minus({ milliseconds: 60 }) } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push([row.id, clock.now() - started]);
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);

    // close the old job at once, and the young one at the first millisecond past its window
    await loop.idle();
    await simulation.jump(started + 21);
    await loop.idle();
    expect(reconciled).toEqual([
        ["old", 0],
        ["young", 21],
    ]);
});

test("wake by relation", async () => {
    // record an open job in each of two spaces, and relate a note to its space's jobs
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation);
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values([
                { id: "first", scope: "space", status: "open", dueAt: 0 },
                { id: "second", scope: "other", status: "open", dueAt: 0 },
            ])
            .execute(),
    );
    const related = defineRelations({ note, job }, (relate) => ({
        note: { jobs: relate.many.job({ from: relate.note.scope, to: relate.job.scope }) },
    }));

    // reconcile each job alone, woken through a note's relation to its space's jobs
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reads: [{ table: note, fields: ["scope"], path: [related.get(note, "jobs")] }],
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);
    await loop.idle();
    const listed = reconciled.splice(0).toSorted();

    // reconcile the first again on a note in its space
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "note", scope: "space" }).execute(),
    );
    await loop.idle();
    expect({ listed, woken: reconciled }).toEqual({
        listed: ["first", "second"],
        woken: ["first"],
    });
});

test("wake by stored condition", async () => {
    // record two waiting jobs in one space, each waiting for a note of its own name
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [waiter, note, lock]);
    await database.transaction((transaction) =>
        transaction
            .insert(waiter)
            .values([
                { id: "first", scope: "space", condition: { id: "first" } },
                { id: "second", scope: "space", condition: { id: "second" } },
            ])
            .execute(),
    );

    // reconcile a waiter once a note matching its condition changes
    const reconciled: string[] = [];
    const controller: Controller<typeof waiter> = {
        name: "waiter",
        table: waiter,
        when: { scope: "space" },
        reads: [
            {
                table: note,
                fields: ["scope"],
                matches: { conditions: (row) => [row["condition"]], where: { scope: "space" } },
            },
        ],
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);
    await loop.idle();
    reconciled.splice(0);

    // reconcile the second alone on the note it waits for
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "second", scope: "space" }).execute(),
    );
    await loop.idle();
    expect(reconciled).toEqual(["second"]);
});

test("wake by a stored condition on a composite", async () => {
    // record a waiter for a pointer to the note 'second'
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [waiter, pointer, lock]);
    await database.transaction((transaction) =>
        transaction
            .insert(waiter)
            .values({ id: "waiting", scope: "space", condition: { target: { id: "second" } } })
            .execute(),
    );

    // reconcile the waiter once a pointer matching its condition changes
    const reconciled: string[] = [];
    const controller: Controller<typeof waiter> = {
        name: "waiter",
        table: waiter,
        when: { scope: "space" },
        reads: [
            {
                table: pointer,
                fields: ["targetId"],
                matches: { conditions: (row) => [row["condition"]], where: { scope: "space" } },
            },
        ],
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);
    await loop.idle();
    reconciled.splice(0);

    // pass over a pointer to another note, then wake on a pointer to the awaited one
    const insert = (id: string, target: string) =>
        database.transaction((transaction) =>
            transaction
                .insert(pointer)
                .values({ id, scope: "space", targetScope: "space", targetId: target })
                .execute(),
        );
    await insert("other", "first");
    await loop.idle();
    const passed = reconciled.splice(0);
    await insert("awaited", "second");
    await loop.idle();
    expect({ passed, woken: reconciled }).toEqual({ passed: [], woken: ["waiting"] });
});

test("refuse misplaced now comparisons", async () => {
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation);
    const declare = (when: Controller<typeof job>["when"]) => () =>
        new ControlLoop(database, [
            {
                projections: [],
                controllers: [{ name: "job", table: job, when, reconcile: async () => {} }],
                cursors: [],
            },
        ]);

    expect(declare({ dueAt: { gte: now } })).toThrow(
        "controller 'job' compares now outside a field's lt or lte at the top of its condition or of its OR's branches",
    );
    expect(declare({ OR: [{ AND: [{ dueAt: { lte: now } }] }] })).toThrow(
        "controller 'job' compares now outside a field's lt or lte at the top of its condition or of its OR's branches",
    );
});

test("reconcile at an OR branch's time", async () => {
    // keep a done job due in a minute, pending while open or once due
    await using simulation = testSimulation();
    const { database, world, write } = await openJobs(simulation);
    const start = world.clock.now();
    await write([{ id: "later", status: "done", dueAt: start + 60_000 }]);
    const reconciled: number[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { OR: [{ status: "open" }, { dueAt: { lte: now } }] },
        reconcile: async (rows) => {
            reconciled.push(world.clock.now() - start);
            await database.transaction((transaction) =>
                transaction
                    .update(job)
                    .set({ dueAt: Number.MAX_SAFE_INTEGER })
                    .where(eq(job.id, nth(rows, 0).id))
                    .execute(),
            );
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // reconcile it at its due time, not before
    await loop.idle();
    const before = [...reconciled];
    await simulation.jump(start + 60_000);
    await loop.idle();
    await tasks.close();
    expect({ before, after: reconciled }).toEqual({ before: [], after: [60_000] });
});

test("select jobs by change", async () => {
    // record an open job in each of two spaces
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation);
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values([
                { id: "first", scope: "space", status: "open", dueAt: 0 },
                { id: "second", scope: "other", status: "open", dueAt: 0 },
            ])
            .execute(),
    );

    // reconcile each space's jobs together, selected by a note in the space
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        by: ["scope"],
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        reconcile: async (rows) => {
            reconciled.push(rows.map((row) => row.id).join(","));
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);
    await loop.idle();

    // reconcile a space's jobs again on a note in the space
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "note", scope: "space" }).execute(),
    );
    await loop.idle();
    expect(reconciled.toSorted()).toEqual(["first", "first", "second"]);
});

test("wake observations selectively", async () => {
    // record a job of a space, and an order there whose watches select it
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [job, note, order, lock]);
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values({ id: "first", scope: "space", status: "open", dueAt: 0 })
            .execute(),
    );
    await database.transaction((transaction) =>
        transaction
            .insert(order)
            .values({ id: "order", scope: "space", generation: 1, state: "new" })
            .execute(),
    );

    // count the passes of a controller watching desired changes, and of one observing too
    const counted = { desired: 0, observing: 0 };
    const controller = (
        name: keyof typeof counted,
        isObserving: boolean,
    ): Controller<typeof job> => ({
        name,
        table: job,
        when: { status: "open" },
        by: ["scope"],
        reads: [
            {
                table: order,
                fields: ["generation", "state"],
                isObserving,
                on: { scope: "scope" },
            },
        ],
        reconcile: async () => {
            counted[name] += 1;
        },
    });
    const loop = new ControlLoop(database, [
        {
            projections: [],
            controllers: [controller("desired", false), controller("observing", true)],
            cursors: [],
        },
    ]);
    running(loop);
    await loop.idle();
    const started = { ...counted };

    // update the order's state alone, then its desired state
    await database.transaction((transaction) =>
        transaction.update(order).set({ state: "running" }).where(eq(order.id, "order")).execute(),
    );
    await loop.idle();
    const noted = { ...counted };
    await database.transaction((transaction) =>
        transaction
            .update(order)
            .set({ state: "new", generation: 2 })
            .where(eq(order.id, "order"))
            .execute(),
    );
    await loop.idle();

    // wake the observing watch alone on the observation, and both on the desired change
    expect({
        observation: [noted.desired - started.desired, noted.observing - started.observing],
        desired: [counted.desired - noted.desired, counted.observing - noted.observing],
    }).toEqual({ observation: [0, 1], desired: [1, 1] });
});

test("wake a JSON key watch on its key alone", async () => {
    // record a job and a report with two conditions
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [job, report, lock]);
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values({ id: "first", scope: "space", status: "open", dueAt: 0 })
            .execute(),
    );
    await database.transaction((transaction) =>
        transaction
            .insert(report)
            .values({ id: "report", scope: "space", conditions: { plan: "new", serve: "new" } })
            .execute(),
    );

    // count the passes of a controller watching the plan condition
    let passes = 0;
    const loop = new ControlLoop(database, [
        {
            projections: [],
            controllers: [
                {
                    name: "plan",
                    table: job,
                    when: { status: "open" },
                    by: ["scope"],
                    reads: [{ table: report, fields: ["conditions.plan"], on: { scope: "scope" } }],
                    reconcile: async () => {
                        passes += 1;
                    },
                },
            ],
            cursors: [],
        },
    ]);
    running(loop);
    await loop.idle();
    const started = passes;

    // change the serve condition, then the plan condition
    const write = async (conditions: Record<string, string>) => {
        await database.transaction((transaction) =>
            transaction.update(report).set({ conditions }).where(eq(report.id, "report")).execute(),
        );
        await loop.idle();

        return passes - started;
    };
    const served = await write({ plan: "new", serve: "done" });
    const planned = await write({ plan: "done", serve: "done" });

    // wake it on the plan condition alone
    expect({ served, planned }).toEqual({ served: 0, planned: 1 });
});

test("select own rows again on observations of the fields the condition reads", async () => {
    // record an order, with a controller selecting it by its scope and one by its state
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [order, lock]);
    await database.transaction((transaction) =>
        transaction
            .insert(order)
            .values({ id: "order", scope: "space", generation: 1, state: "new" })
            .execute(),
    );
    const counted = { scope: 0, state: 0 };
    const controller = (
        name: keyof typeof counted,
        when: Controller<typeof order>["when"],
    ): Controller<typeof order> => ({
        name,
        table: order,
        when,
        reconcile: async () => {
            counted[name] += 1;
        },
    });
    const loop = new ControlLoop(database, [
        {
            projections: [],
            controllers: [
                controller("scope", { scope: "space" }),
                controller("state", { state: { in: ["new", "running"] } }),
            ],
            cursors: [],
        },
    ]);
    running(loop);
    await loop.idle();
    const started = { ...counted };

    // observe the order's state, leaving its generation
    await database.transaction((transaction) =>
        transaction.update(order).set({ state: "running" }).where(eq(order.id, "order")).execute(),
    );
    await loop.idle();

    // select it again for the controller reading the state alone
    expect([counted.scope - started.scope, counted.state - started.state]).toEqual([0, 1]);
});

test("capture lasting transient failures", async () => {
    // record three open jobs
    const simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await write([
        { id: "peer", status: "open", dueAt: 0 },
        { id: "broken", status: "open", dueAt: 0 },
        { id: "misrouted", status: "open", dueAt: 0 },
    ]);

    // leave "peer" unavailable until told otherwise, fail "broken" once, and misroute "misrouted" once
    const clock = simulation.clock;
    const started = clock.now();
    let isDown = true;
    let isBroken = true;
    let isMisrouted = true;
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            if (id === "peer" && isDown) {
                throw Failure.error(Failure.http("SERVICE_UNAVAILABLE", "service unavailable"));
            } else if (id === "broken" && isBroken) {
                isBroken = false;
                throw Failure.error(Failure.http("PRECONDITION_FAILED", "broken"));
            } else if (id === "misrouted" && isMisrouted) {
                isMisrouted = false;
                throw Failure.error({
                    code: "MISDIRECTED_REQUEST",
                    reason: "PARTITION_MOVED",
                    domain: "@example/space",
                    message: "space lives in another partition",
                });
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        { retry: { initialInterval: 5, maximumInterval: 5 }, transientFor: 40 },
    );
    running(loop);

    // capture "broken" at once and "peer" once it lasts
    const reported: [string, number, string | undefined][] = [];
    const take = () => {
        const failed = telemetry
            .records()
            .filter((record) => record.event === "exception")
            .map((record): [string, number, string | undefined] => [
                String(record.attributes["destack.key"]),
                clock.now() - started,
                record.severity,
            ]);
        telemetry.take();
        reported.push(...failed);
    };
    await loop.idle();
    take();
    const atOnce = [...reported];
    for (let retried = 0; retried < 8; retried += 1) {
        await simulation.jump(clock.now() + 5);
        await loop.idle();
        take();
    }
    isDown = false;
    await simulation.jump(clock.now() + 5);
    await loop.idle();
    take();
    expect({ atOnce, reported }).toEqual({
        atOnce: [['{"id":"broken"}', 0, "ERROR"]],
        reported: [
            ['{"id":"broken"}', 0, "ERROR"],
            ['{"id":"peer"}', 40, "ERROR"],
        ],
    });
});

test("wait at least the asked wait", async () => {
    // fail "asked" with a 3 s wait and "unasked" without, until each fourth attempt
    const simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([
        { id: "asked", status: "open", dueAt: 0 },
        { id: "unasked", status: "open", dueAt: 0 },
    ]);
    const clock = simulation.clock;
    const started = clock.now();
    const attempts: [string, number][] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            attempts.push([id, clock.now() - started]);
            if (attempts.filter(([each]) => each === id).length < 4) {
                const failure = Failure.http("SERVICE_UNAVAILABLE", "service unavailable");
                throw Failure.error(id === "asked" ? { ...failure, retryAfter: 3000 } : failure);
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        { retry: { initialInterval: 1000, maximumInterval: 60_000 } },
    );
    running(loop);

    // run until both succeed
    await loop.idle();
    for (const at of [1000, 3000, 6000, 7000, 10_000]) {
        await simulation.jump(started + at);
        await loop.idle();
    }

    // expect "asked" 3 s apart until the backoff passes it
    expect(attempts.toSorted(([left], [right]) => left.localeCompare(right))).toEqual([
        ["asked", 0],
        ["asked", 3000],
        ["asked", 6000],
        ["asked", 10_000],
        ["unasked", 0],
        ["unasked", 1000],
        ["unasked", 3000],
        ["unasked", 7000],
    ]);
});

test("retry a first lost race at once", async () => {
    // lose a race on the first two attempts, as a concurrent commit changed what the pass read
    const simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "raced", status: "open", dueAt: 0 }]);
    const clock = simulation.clock;
    const started = clock.now();
    const attempts: number[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async () => {
            attempts.push(clock.now() - started);
            if (attempts.length < 3) {
                throw DatabaseError.of(
                    "UPDATE_CONFLICT",
                    "cannot commit the transaction: another commit changed what it read in 'job'",
                );
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        { retry: { initialInterval: 60_000, maximumInterval: 60_000 } },
    );
    running(loop);

    // run again at once after the first loss, and a backoff after the second
    await loop.idle();
    await simulation.jump(started + 60_000);
    await loop.idle();
    expect(attempts).toEqual([0, 0, 60_000]);
});

test("retry undeclared failures", async () => {
    // throw a TypeError for "defect" until its third attempt, and refuse "refused" for good
    const simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await write([
        { id: "defect", status: "open", dueAt: 0 },
        { id: "refused", status: "open", dueAt: 0 },
    ]);
    const clock = simulation.clock;
    const started = clock.now();
    const attempts: [string, number][] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            attempts.push([id, clock.now() - started]);
            if (id === "refused") {
                throw Failure.error(Failure.http("BAD_REQUEST", "refused"));
            } else if (attempts.filter(([each]) => each === id).length < 3) {
                throw new TypeError("undefined is not an object");
            }
        },
    };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [controller], cursors: [] }],
        { retry: { initialInterval: 60_000, maximumInterval: 60_000 } },
    );
    running(loop);

    // run until "defect" succeeds a backoff apart, with "refused" tried once
    await loop.idle();
    for (const at of [60_000, 120_000]) {
        await simulation.jump(started + at);
        await loop.idle();
    }
    const captured = telemetry
        .records()
        .filter((record) => record.event === "exception")
        .map((record) => String(record.attributes["destack.key"]));
    telemetry.take();
    expect({
        attempts: attempts.toSorted(([left], [right]) => left.localeCompare(right)),
        captured: captured.toSorted(),
    }).toEqual({
        attempts: [
            ["defect", 0],
            ["defect", 60_000],
            ["defect", 120_000],
            ["refused", 0],
        ],
        // capture each failure once, the defect's repeats left out
        captured: ['{"id":"defect"}', '{"id":"refused"}'],
    });
});

test("cap key concurrency", async () => {
    // record three open jobs
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write(["a", "b", "c"].map((id) => ({ id, status: "open", dueAt: 0 })));

    // block each reconciliation until released
    const releases = new Map<string, () => void>();
    let active = 0;
    let most = 0;
    const started: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        concurrency: 2,
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            started.push(id);
            active += 1;
            most = Math.max(most, active);
            await new Promise<void>((release) => {
                releases.set(id, release);
            });
            active -= 1;
        },
    };
    const stopping = new AbortController();
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    const tasks = new TaskGroup(stopping.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        stopping.abort();
        releases.forEach((release) => release());
        await tasks.join();
    });

    // change the first while it runs and finish the second
    await waitEqual(simulation, () => started.length, 2);
    const first = nth(started, 0);
    const second = nth(started, 1);
    const third = nth(
        ["a", "b", "c"].filter((id) => !started.includes(id)),
        0,
    );
    await database.transaction((transaction) =>
        transaction.update(job).set({ dueAt: 1 }).where(eq(job.id, first)).execute(),
    );
    found(releases, second)();
    await waitEqual(simulation, () => started, [first, second, third]);

    // reconcile the first again after it finishes
    found(releases, first)();
    await waitEqual(simulation, () => started, [first, second, third, first]);
    expect(most).toBe(2);
});

test("lock keys across instances", async () => {
    // run two instances of the loop over two connections to one database
    await using simulation = testSimulation();
    const { storage, database, write } = await openJobs(simulation);
    const other = await storage.connect([job, note, lock]);
    onTestFinished(() => other.close());
    await write([{ id: "shared", status: "open", dueAt: 0 }]);

    // record which instance reconciles the shared job, holding it until stopped
    const reconciled: string[] = [];
    const controllerOf = (instance: string): Controller<typeof job> => ({
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (_rows, { signal }) => {
            reconciled.push(instance);
            await waitAborted(signal);
        },
    });
    const runs = [
        new ControlLoop(database, [
            { projections: [], controllers: [controllerOf("first")], cursors: [] },
        ]),
        new ControlLoop(other, [
            { projections: [], controllers: [controllerOf("second")], cursors: [] },
        ]),
    ].map((loop) => {
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));

        return tasks;
    });
    onTestFinished(async () => {
        await Promise.all(runs.map((tasks) => tasks.close()));
    });

    // reconcile the job on one instance alone, then hand it to the other once the holder stops
    await waitEqual(simulation, () => reconciled.length, 1);
    const holder = nth(reconciled, 0);
    await nth(runs, holder === "first" ? 0 : 1).close();
    await expect.poll(() => reconciled).toEqual([holder, holder === "first" ? "second" : "first"]);
});

test("run again only the keys of a released lock", async () => {
    // run two instances of the loop over two connections to one database
    await using simulation = testSimulation();
    const { storage, database, write, telemetry } = await openJobs(simulation);
    const other = await storage.connect([job, note, lock]);
    onTestFinished(() => other.close());
    await write([{ id: "shared", status: "open", dueAt: 0 }]);

    // lead both controllers on the first instance, leaving the second's keys waiting
    const controllerOf = (name: string): Controller<typeof job> => ({
        name,
        table: job,
        when: { status: "open" },
        reconcile: async () => {},
    });
    const setOf = (names: readonly string[]) => ({
        projections: [],
        controllers: names.map((name) => controllerOf(name)),
        cursors: [],
    });
    const first = new ControlLoop(database, [setOf(["a", "b"])]);
    const second = new ControlLoop(other, [setOf(["a", "b"])]);
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => first.run(signal));
    await first.idle();

    // start the second instance once the first holds both locks
    tasks.run((signal) => second.run(signal));
    await second.idle();

    // remove one controller from the first instance, releasing its lock alone
    first.update([setOf(["b"])]);

    // run again the waiting key of the released lock, leaving the other lock's waiting
    const requeued = () =>
        telemetry
            .records()
            .filter((record) => record.event === "destack.controller.requeued")
            .map((record) => record.attributes["destack.controller.name"]);
    await waitEqual(simulation, requeued, ["a"]);
});

test("take a lock again after a failure", async () => {
    // fail the first take of the controller's lock
    await using simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await write([{ id: "open", status: "open", dueAt: 0 }]);
    const reconciled: string[] = [];
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [recording(reconciled)], cursors: [] }],
        { retry: { initialInterval: 5, maximumInterval: 5 } },
    );
    failNext(database, "before");
    running(loop);
    await loop.idle();
    const failures = takeFailures(telemetry);
    const failed = reconciled.splice(0);

    // reconcile the job at its retry
    await simulation.jump(simulation.clock.now() + 5);
    await loop.idle();
    expect({ failures, failed, reconciled }).toEqual({
        failures: ['{"id":"open"}: the connection was lost'],
        failed: [],
        reconciled: ["open"],
    });
});

test("release the locks after a failed take", async () => {
    // commit the take of the controller's lock, and lose its answer
    await using simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await write([{ id: "open", status: "open", dueAt: 0 }]);
    const reconciled: string[] = [];
    const set = { projections: [], controllers: [recording(reconciled)], cursors: [] };
    const first = new ControlLoop(database, [set]);
    const tasks = new TaskGroup();
    failNext(database, "after");
    tasks.run((signal) => first.run(signal));
    await first.idle();
    const failures = takeFailures(telemetry);

    // stop the loop before its retry
    await tasks.close();
    const locks = await database.select().from(lock);
    const failed = reconciled.splice(0);

    // reconcile the job in the next loop of the database
    const second = new ControlLoop(database, [set]);
    running(second);
    await second.idle();
    expect({ failures, locks, failed, reconciled }).toEqual({
        failures: ['{"id":"open"}: the connection was lost'],
        locks: [],
        failed: [],
        reconciled: ["open"],
    });
});

test("refuse a running reconciliation for an immediate retry once its loop stops", async () => {
    // hold one job's reconciliation until its signal aborts, keeping the abort's reason
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "held", status: "open", dueAt: 0 }]);
    let started = 0;
    const reasons: unknown[] = [];
    const loop = new ControlLoop(database, [
        {
            projections: [],
            controllers: [
                {
                    name: "job",
                    table: job,
                    when: { status: "open" },
                    reconcile: async (_rows, { signal }) => {
                        started += 1;
                        await waitAborted(signal);
                        reasons.push(signal.reason);
                    },
                },
            ],
            cursors: [],
        },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // stop the loop while the job reconciles
    await waitEqual(simulation, () => started, 1);
    await tasks.close();

    // refuse it for an immediate retry
    expect(
        reasons.map((reason) => [
            DatabaseError.is(reason) ? reason.reason : reason,
            Failure.of(reason).retryAfter,
        ]),
    ).toEqual([["CONTROL_UNAVAILABLE", 0]]);
});

test("follow pending keys", async () => {
    // record two open jobs
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([
        { id: "kept", status: "open", dueAt: 0 },
        { id: "closed", status: "open", dueAt: 0 },
    ]);

    // follow each open job until stopped
    const events: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        concurrency: Infinity,
        follow: async (rows, { signal, synced }) => {
            const { id } = nth(rows, 0);
            events.push(`${id} started`);
            synced();
            await waitAborted(signal);
            events.push(`${id} stopped`);
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();

    // stop the closed job's follow, then every follow with the loop
    await database.transaction((transaction) =>
        transaction.update(job).set({ status: "done" }).where(eq(job.id, "closed")).execute(),
    );
    await waitEqual(simulation, () => events.includes("closed stopped"), true);
    await tasks.close();
    expect(events.toSorted()).toEqual([
        "closed started",
        "closed stopped",
        "kept started",
        "kept stopped",
    ]);
});

test("capture failing follows", async () => {
    // record an open job
    await using simulation = testSimulation();
    const { database, write, telemetry } = await openJobs(simulation);
    await write([{ id: "refused", status: "open", dueAt: 0 }]);

    // fail the follow at once with a refusal
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        follow: async () => {
            throw Failure.error(Failure.http("FORBIDDEN", "refused"));
        },
    };
    running(
        new ControlLoop(database, [{ projections: [], controllers: [controller], cursors: [] }]),
    );

    // capture the refusal for the key
    await simulation.until(() => telemetry.exceptions().length > 0);
    expect(takeFailures(telemetry)).toEqual(['{"id":"refused"}: refused']);
});

test("capture failures in their pass's span", async () => {
    // record a job to reconcile and one to follow
    await using simulation = testSimulation();
    const { database, write, recorded, telemetry } = await openJobs(simulation);
    await write([
        { id: "reconciled", status: "open", dueAt: 0 },
        { id: "followed", status: "pending", dueAt: 0 },
    ]);

    // refuse both at once
    const controllers: Controller<typeof job>[] = [
        { name: "reconcile", table: job, when: { status: "open" }, reconcile: refuse },
        { name: "follow", table: job, when: { status: "pending" }, follow: refuse },
    ];
    running(new ControlLoop(database, [{ projections: [], controllers, cursors: [] }]));

    // pair each captured exception's span with the pass of its controller
    await simulation.until(() => telemetry.exceptions().length === 2);
    const passes = new Map(
        recorded.spans
            .filter((span) => span.name === "destack.controller.pass")
            .map((span) => [span.spanContext().spanId, span.attributes["destack.controller.name"]]),
    );
    const captured = recorded.logs
        .filter((record) => record.eventName === "exception")
        .map((record) => String(passes.get(record.spanContext?.spanId ?? "")))
        .toSorted((left, right) => left.localeCompare(right));
    const failures = takeFailures(telemetry).toSorted((left, right) => left.localeCompare(right));
    expect({ captured, failures }).toEqual({
        captured: ["follow", "reconcile"],
        failures: ['{"id":"followed"}: refused', '{"id":"reconciled"}: refused'],
    });
});

test("take cursor changes once", async () => {
    // append a note in space a and one in b before the start
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    await append("other", "b");

    // take the notes past the checkpoint and move it past them
    const taken: string[] = [];
    const cursor: Cursor = {
        name: "note-cursor",
        tables: [note],
        take: async () => {
            const after = (await database.log.checkpoint("note-cursor")) ?? 0;
            const page = await database.log.read({ tables: [note], after });
            taken.push(...page.changes.map((change) => `${change.scope}/${change.key["id"]}`));
            await database.log.move(
                { name: "note-cursor", tables: [note] },
                after,
                page.sequence,
                Number.MAX_SAFE_INTEGER,
            );
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    running(loop);

    // take the notes appended before the start, then those appended later
    await waitEqual(simulation, () => taken, ["a/first", "b/other"]);
    await append("second", "a");
    await append("again", "b");
    await waitEqual(simulation, () => taken, ["a/first", "b/other", "a/second", "b/again"]);
    await loop.idle();
    expect(taken).toEqual(["a/first", "b/other", "a/second", "b/again"]);
});

test("take more changes at one instant than a key may pass", async () => {
    // append notes one at a time, each taken before the next, with the clock standing still
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const taken: string[] = [];
    const cursor: Cursor = {
        name: "note-cursor",
        tables: [note],
        take: async () => {
            const after = (await database.log.checkpoint("note-cursor")) ?? 0;
            const page = await database.log.read({ tables: [note], after });
            taken.push(...page.changes.map((change) => change.key["id"]));
            await database.log.move(
                { name: "note-cursor", tables: [note] },
                after,
                page.sequence,
                Number.MAX_SAFE_INTEGER,
            );
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    running(loop);
    await loop.idle();
    const started = simulation.clock.now();
    const ids = Array.from({ length: BUSY_CHANGES }, (_, index) => `note-${index}`);
    for (const id of ids) {
        await database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope: "a" }).execute(),
        );
        await loop.idle();
    }

    // take each note in its own pass, as new changes are progress rather than a livelock
    expect({ taken, isStill: simulation.clock.now() === started }).toEqual({
        taken: ids,
        isStill: true,
    });
});

test("take cursor batches by age", async () => {
    // place the cursor and append a note before the start
    const simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    await database.log.place({ name: "note-batch", tables: [note] }, Number.MAX_SAFE_INTEGER);
    const append = (id: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope: "a" }).execute(),
        );
    await append("first");

    // record when each page is taken, moving the checkpoint past it
    const taken: number[] = [];
    const cursor: Cursor = {
        name: "note-batch",
        tables: [note],
        batch: { age: 50 },
        take: async () => {
            const after = (await database.log.checkpoint("note-batch")) ?? 0;
            const page = await database.log.read({ tables: [note], after });
            taken.push(simulation.clock.now() - started);
            await database.log.move(
                { name: "note-batch", tables: [note] },
                after,
                page.sequence,
                Number.MAX_SAFE_INTEGER,
            );
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // take the first a batch after it, then a later append a batch after it
    await loop.idle();
    await simulation.jump(started + 50);
    await loop.idle();
    await simulation.jump(started + 60);
    await append("second");
    await loop.idle();
    await simulation.jump(started + 110);
    await loop.idle();
    await tasks.close();
    expect(taken).toEqual([50, 110]);
});

test("take a cursor batch by its first change across restarts", async () => {
    // place the cursor and append a note before the first start
    const simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    const read = { name: "note-restart", tables: [note] };
    await database.log.place(read, Number.MAX_SAFE_INTEGER);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "a" }).execute(),
    );

    // record when each page is taken
    const taken: number[] = [];
    const cursor: Cursor = {
        ...read,
        batch: { age: 50 },
        take: async () => {
            const after = (await database.log.checkpoint(read.name)) ?? 0;
            const page = await database.log.read({ tables: [note], after });
            taken.push(simulation.clock.now() - started);
            await database.log.move(read, after, page.sequence, Number.MAX_SAFE_INTEGER);
        },
    };

    // restart the loop before the batch passes, then run it until then
    for (const until of [30, 50]) {
        const loop = new ControlLoop(database, [
            { projections: [], controllers: [], cursors: [cursor] },
        ]);
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await simulation.jump(started + until);
        await loop.idle();
        await tasks.close();
    }

    expect(taken).toEqual([50]);
});

test("take a cursor again later", async () => {
    // place a cursor that waits longer than its batch
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    const read = { name: "note-later", tables: [note] };
    await database.log.place(read, Number.MAX_SAFE_INTEGER);
    const taken: number[] = [];
    const cursor: Cursor = {
        ...read,
        batch: { age: 50 },
        take: async () => {
            const at = simulation.clock.now();
            taken.push(at - started);

            return at < started + 80 ? started + 80 : undefined;
        },
    };
    running(new ControlLoop(database, [{ projections: [], controllers: [], cursors: [cursor] }]));
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "a" }).execute(),
    );

    await waitEqual(simulation, () => taken, [50, 80]);
    expect(taken).toEqual([50, 80]);
});

test("run a cursor without changes", async () => {
    // place a cursor that runs every 50 ms, whose table has no change
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    const read = { name: "note-interval", tables: [note] };
    await database.log.place(read, Number.MAX_SAFE_INTEGER);
    const taken: number[] = [];
    const cursor: Cursor = {
        ...read,
        batch: { age: 50 },
        interval: 50,
        take: async () => {
            taken.push(simulation.clock.now() - started);
        },
    };

    // run it at the start and after each interval, leaving no alarm
    let alarm: number | null = null;
    const left: (number | null)[] = [];
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [], cursors: [cursor] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarm = at - started;
                },
                deleteAlarm: async () => {
                    alarm = null;
                },
            },
        },
    );
    running(loop);
    for (const at of [0, 50, 100]) {
        await simulation.jump(started + at);
        await loop.idle();
        left.push(alarm);
    }
    expect({ taken, left }).toEqual({ taken: [0, 50, 100], left: [null, null, null] });
});

test("set no alarm for an empty batch", async () => {
    // place a cursor whose table has no change
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    const read = { name: "note-alarm", tables: [note] };
    await database.log.place(read, Number.MAX_SAFE_INTEGER);

    // record each alarm of a loop with the cursor
    const alarms: (number | null)[] = [];
    const cursor: Cursor = { ...read, batch: { age: 50 }, take: async () => {} };
    const loop = new ControlLoop(
        database,
        [{ projections: [], controllers: [], cursors: [cursor] }],
        {
            alarm: {
                setAlarm: async (at) => {
                    alarms.push(at - started);
                },
                deleteAlarm: async () => {
                    alarms.push(null);
                },
            },
        },
    );
    running(loop);
    await loop.idle();
    const empty = [...alarms];

    // set it once a note is added
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "a" }).execute(),
    );
    await waitEqual(simulation, () => alarms, [50]);

    expect({ empty, alarms }).toEqual({ empty: [], alarms: [50] });
});

test("take cursor batches by size or age", async () => {
    // place the cursor and append a full batch before the start
    const simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const started = simulation.clock.now();
    await database.log.place({ name: "note-size", tables: [note] }, Number.MAX_SAFE_INTEGER);
    const append = (...ids: string[]) =>
        database.transaction((transaction) =>
            transaction
                .insert(note)
                .values(ids.map((id) => ({ id, scope: "a" })))
                .execute(),
        );
    await append("a1", "a2", "a3");

    // record when each page is taken and its notes, moving the checkpoint past it
    const taken: (readonly [number, readonly unknown[]])[] = [];
    const cursor: Cursor = {
        name: "note-size",
        tables: [note],
        batch: { age: 1000, size: 3 },
        take: async () => {
            const after = (await database.log.checkpoint("note-size")) ?? 0;
            const page = await database.log.read({ tables: [note], after });
            taken.push([
                simulation.clock.now() - started,
                page.changes.map((change) => change.key.id),
            ]);
            await database.log.move(
                { name: "note-size", tables: [note] },
                after,
                page.sequence,
                Number.MAX_SAFE_INTEGER,
            );
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // take the full batch at once, a filled one when it fills, and a short one by its age
    await loop.idle();
    await simulation.jump(started + 10);
    await append("b1");
    await append("b2", "b3");
    await loop.idle();
    await simulation.jump(started + 20);
    await append("c1");
    await loop.idle();
    await simulation.jump(started + 1020);
    await loop.idle();
    await tasks.close();
    expect(taken).toEqual([
        [0, ["a1", "a2", "a3"]],
        [10, ["b1", "b2", "b3"]],
        [1020, ["c1"]],
    ]);
});

test("project changed keys across restarts", async () => {
    // record notes in two spaces before the first start
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    await append("second", "b");

    // project a space from its notes, listing every space with notes
    const projected: string[] = [];
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key) => {
            projected.push(key);
        },
    };
    const start = async () => {
        const loop = new ControlLoop(
            database,
            [{ controllers: [], projections: [projection], cursors: [], position: "control" }],
            { positionInterval: 0 },
        );
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();

        return async () => {
            await tasks.close();
        };
    };

    // project both at the first start, which places the position, then the one a note touches
    const stop = await start();
    const initial = projected.splice(0);
    const isPlaced = (await database.log.checkpoint("control")) !== undefined;
    await append("third", "b");
    await simulation.until(() => projected.length > 0);
    const changed = projected.splice(0);
    await stop();

    // project nothing at an unchanged restart, and the space a note touched while stopped at the next
    const unchanged = await start();
    const restarted = projected.splice(0);
    await unchanged();
    await append("fourth", "a");
    const caught = await start();
    const resumed = projected.splice(0);
    await caught();
    expect({ initial: initial.toSorted(), isPlaced, changed, restarted, resumed }).toEqual({
        initial: ["a", "b"],
        isPlaced: true,
        changed: ["b"],
        restarted: [],
        resumed: ["a"],
    });
});

test("project the changed keys alone, and those owed at a stop, across restarts", async () => {
    // record 1,000 notes in spaces of their own
    await using simulation = testSimulation();
    const { database, telemetry } = await openJobs(simulation, [note, lock]);
    const append = (ids: readonly string[]) =>
        database.transaction((transaction) =>
            transaction
                .insert(note)
                .values(ids.map((id) => ({ id, scope: id })))
                .execute(),
        );
    await append(Array.from({ length: 1000 }, (_, index) => `note-${index}`));

    // project each changed space, refusing one and stopping within another while told to
    const projected: string[] = [];
    const entered = Promise.withResolvers<void>();
    let isBlocking = false;
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key, { signal }) => {
            projected.push(key);
            if (isBlocking && key === "refused") {
                throw new TypeError("the space is refused");
            } else if (isBlocking && key === "stopped") {
                entered.resolve();
                await waitAborted(signal);
                signal.throwIfAborted();
            }
        },
    };
    const alarms: number[] = [];
    const alarm = {
        setAlarm: async (at: number) => void alarms.push(at),
        deleteAlarm: async () => {},
    };
    const start = () => {
        const set = { controllers: [], projections: [projection], cursors: [], position: "set" };
        const loop = new ControlLoop(database, [set], { positionInterval: 0, alarm });
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));

        return { loop, tasks };
    };

    // project the retained changes at the first start, and none at the next
    const first = start();
    await first.loop.idle();
    await first.tasks.close();
    const initial = new Set(projected.splice(0)).size;
    const second = start();
    await second.loop.idle();
    await second.tasks.close();
    const unchanged = projected.splice(0);

    // stop while one space fails and another still projects
    isBlocking = true;
    const third = start();
    await third.loop.idle();
    await append(["done", "refused", "stopped"]);
    await entered.promise;
    await simulation.until(() => projected.includes("refused") && projected.includes("done"));
    await third.tasks.close();
    projected.splice(0);
    telemetry.take();

    // project the owed spaces alone
    isBlocking = false;
    const restartedAt = simulation.clock.now();
    alarms.splice(0);
    const fourth = start();
    await simulation.until(() => projected.length >= 2);
    await fourth.loop.idle();
    await fourth.tasks.close();
    const early = alarms.filter((at) => at < restartedAt);
    expect({ initial, unchanged, owed: projected.toSorted(), early }).toEqual({
        initial: 1000,
        unchanged: [],
        owed: ["refused", "stopped"],
        early: [],
    });
});

test("project every key once the log is compacted past a position", async () => {
    // follow the spaces notes change
    await using simulation = testSimulation();
    const { database, world } = await openJobs(simulation, [note, lock]);
    const append = (id: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope: id }).execute(),
        );
    const projected: string[] = [];
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key) => {
            projected.push(key);
        },
    };
    const pass = async () => {
        const set = { controllers: [], projections: [projection], cursors: [], position: "set" };
        const loop = new ControlLoop(database, [set], { positionInterval: 0 });
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await tasks.close();
    };
    await append("first");
    await pass();
    projected.splice(0);

    // compact a change past the stopped loop's expired position, then make another
    await append("compacted");
    const expired = world.clock.now() + 8 * 24 * 60 * 60_000;
    await database.log.compact(expired, expired);
    await append("retained");
    await pass();
    const all = projected.splice(0).toSorted();

    // project the changed space alone from the new position on
    await append("next");
    await pass();
    expect({ all, next: projected }).toEqual({
        all: ["compacted", "first", "retained"],
        next: ["next"],
    });
});

test("write no checkpoint above the most due keys", async () => {
    // refuse every space of some notes
    await using simulation = testSimulation();
    const { database, telemetry } = await openJobs(simulation, [note, lock]);
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        concurrency: 100,
        project: async () => {
            throw new TypeError("the space is refused");
        },
    };
    const owedAfter = async (position: string, from: number, count: number) => {
        // note the spaces, and stop once each was refused
        await database.transaction((transaction) =>
            transaction
                .insert(note)
                .values(
                    Array.from({ length: count }, (_, index) => ({
                        id: `note-${from + index}`,
                        scope: `space-${from + index}`,
                    })),
                )
                .execute(),
        );
        const set = { controllers: [], projections: [projection], cursors: [], position };
        const loop = new ControlLoop(database, [set], { positionInterval: 0 });
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await tasks.close();
        telemetry.take();
        const saved = (await database.log.checkpointed([position])).get(position);

        return saved === undefined
            ? undefined
            : Object.keys(saved.jobs["note-spaces"]?.due ?? {}).length;
    };

    // save 1,000 owed keys, and none of 1,001
    const saved = await owedAfter("full", 0, 1000);
    const above = await owedAfter("above", 1000, 1);
    expect({ saved, above }).toEqual({ saved: 1000, above: undefined });
});

test("project keys listed by several inputs", async () => {
    // record a note in one space and an order in another before the start
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, order, lock]);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "a" }).execute(),
    );
    await database.transaction((transaction) =>
        transaction
            .insert(order)
            .values({ id: "second", scope: "b", generation: 1, state: "open" })
            .execute(),
    );

    // project a space from its notes and orders, listing every space with either
    const projected: string[] = [];
    const projection: Projection = {
        name: "spaces",
        key: "scope",
        reads: [
            { table: note, fields: ["scope"] },
            { table: order, fields: ["scope", "state"] },
        ],
        all: [
            { table: note, column: "scope" },
            { table: order, column: "scope" },
        ],
        result: "rows",
        project: async (key) => {
            projected.push(key);
        },
    };
    const loop = new ControlLoop(
        database,
        [{ controllers: [], projections: [projection], cursors: [], position: "control" }],
        { positionInterval: 0 },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    const listed = projected.splice(0);

    // add an order, which wakes its space through the order's input
    await database.transaction((transaction) =>
        transaction
            .insert(order)
            .values({ id: "third", scope: "b", generation: 1, state: "open" })
            .execute(),
    );
    await simulation.until(() => projected.length > 0);
    await tasks.close();

    // expect both spaces listed at the start, then the order's alone
    expect({ listed: listed.toSorted(), changed: projected }).toEqual({
        listed: ["a", "b"],
        changed: ["b"],
    });
});

test("reproject interrupted keys", async () => {
    // record a note, and project its space until the loop stops the first time
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    const projected: string[] = [];
    let isHeld = false;
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key, reconciliation) => {
            projected.push(key);
            if (isHeld) {
                await waitAborted(reconciliation.signal);
            }
        },
    };
    const start = () => {
        const loop = new ControlLoop(
            database,
            [{ controllers: [], projections: [projection], cursors: [], position: "control" }],
            { positionInterval: 0 },
        );
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));

        return {
            loop,
            stop: async () => {
                await tasks.close();
            },
        };
    };

    // place the position, then stop while a changed space still projects
    const first = start();
    await first.loop.idle();
    projected.splice(0);
    isHeld = true;
    await append("second", "b");
    await simulation.until(() => projected.length > 0);
    const held = projected.splice(0);
    await first.stop();

    // project the space again at the next start, as its pass never finished
    isHeld = false;
    const second = start();
    await second.loop.idle();
    const resumed = projected.splice(0);
    await second.stop();
    expect({ held, resumed }).toEqual({ held: ["b"], resumed: ["b"] });
});

test("list in-process projections", async () => {
    // record a note, and project its space into rows and into the process
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "a" }).execute(),
    );
    const projected: string[] = [];
    const projectionOf = (name: string, result: Projection["result"]): Projection => ({
        name,
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result,
        project: async (key) => {
            projected.push(`${name} ${key}`);
        },
    });
    const start = async () => {
        const projections = [projectionOf("rows", "rows"), projectionOf("process", "process")];
        const set = { controllers: [], projections, cursors: [], position: "control" };
        const loop = new ControlLoop(database, [set], { positionInterval: 0 });
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await tasks.close();

        // read which projections ran, as a key may project again for a change the listing already saw
        return [...new Set(projected.splice(0))].toSorted();
    };

    // project both at the first start, and the one kept in the process alone at an unchanged restart
    const initial = await start();
    const restarted = await start();
    expect({ initial, restarted }).toEqual({
        initial: ["process a", "rows a"],
        restarted: ["process a"],
    });
});

test("replay late projections", async () => {
    // place the position
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    const projected: string[] = [];
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key) => {
            projected.push(key);
        },
    };
    const start = async (activation?: Promise<void>) => {
        const set = {
            controllers: [],
            projections: [projection],
            cursors: [],
            position: "control",
        };
        const loop = new ControlLoop(
            database,
            [activation === undefined ? set : { ...set, activation: () => activation }],
            { positionInterval: 0 },
        );
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();

        return {
            loop,
            stop: async () => {
                await tasks.close();
            },
        };
    };
    await (await start()).stop();
    projected.splice(0);

    // note a space, then start inactive
    await append("second", "b");
    const activated = Promise.withResolvers<void>();
    const waiting = await start(activated.promise);
    const before = projected.splice(0);

    // activate
    activated.resolve();
    await simulation.until(() => projected.length > 0);
    await waiting.loop.idle();
    const after = projected.splice(0);
    await waiting.stop();
    expect({ before, after }).toEqual({ before: [], after: ["b"] });
});

test("save positions periodically", async () => {
    // project the spaces with notes, saving the position at most once a minute
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async () => {},
    };
    const loop = new ControlLoop(
        database,
        [{ controllers: [], projections: [projection], cursors: [], position: "control" }],
        { positionInterval: 60_000 },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));

    // save at the first idle, keep that position through a change within the interval
    await loop.idle();
    const first = await database.log.checkpoint("control");
    await append("second", "b");
    await loop.idle();
    const within = await database.log.checkpoint("control");

    // save the log's head at the stop
    await tasks.close();
    const stopped = await database.log.checkpoint("control");
    const { sequence } = await database.log.position();
    expect({ isKept: within === first, isMoved: stopped !== first, stopped }).toEqual({
        isKept: true,
        isMoved: true,
        stopped: sequence,
    });
});

test("save a set's position while another set's follow syncs", async () => {
    // project the spaces with notes in one set, and follow each open job in another, never synced
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation, [note, job, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    await write([{ id: "kept", status: "open", dueAt: 0 }]);
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async () => {},
    };
    const started: string[] = [];
    const follower: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        follow: async (rows, { signal }) => {
            started.push(nth(rows, 0).id);
            await waitAborted(signal);
        },
    };
    const loop = new ControlLoop(
        database,
        [
            { controllers: [], projections: [projection], cursors: [], position: "control" },
            { controllers: [follower], projections: [], cursors: [] },
        ],
        { positionInterval: 0 },
    );
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await waitEqual(simulation, () => started, ["kept"]);

    // add a note
    await append("second", "b");

    // save the projections' position at the log's head while the follow still syncs
    const { sequence } = await database.log.position();
    await simulation.until(async () => (await database.log.checkpoint("control")) === sequence);
    await tasks.close();
    expect(started).toEqual(["kept"]);
});

test("continue jobs in the next loop", async () => {
    // reconcile open jobs, leaving the kept one open, and project the spaces with notes
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, job, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    const open = (id: string) =>
        database.transaction((transaction) =>
            transaction.insert(job).values({ id, scope: "a", status: "open", dueAt: 0 }).execute(),
        );
    await append("first", "a");
    await open("kept");
    const passed: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            const row = nth(rows, 0);
            passed.push(`job ${row.id}`);
            if (row.id !== "kept") {
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key) => {
            passed.push(`space ${key}`);
        },
    };
    const start = async () => {
        const set = {
            controllers: [controller],
            projections: [projection],
            cursors: [],
            position: "set",
        };
        const loop = new ControlLoop(database, [set]);
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();

        return {
            stop: async () => {
                await tasks.close();
            },
        };
    };

    // list every job at the first start
    const first = await start();
    const listed = passed.splice(0).toSorted();
    await first.stop();

    // change a space and open a job between the loops, then continue from the saved position
    await append("second", "b");
    await open("next");
    const second = await start();
    const continued = passed.splice(0).toSorted();
    await second.stop();

    // restart from the saved position, passing nothing
    const third = await start();
    const relisted = passed.splice(0).toSorted();
    await third.stop();
    expect({ listed, continued, relisted }).toEqual({
        listed: ["job kept", "space a"],
        continued: ["job next", "space b"],
        relisted: [],
    });
});

test("update the sets, continuing kept jobs under their new definitions", async () => {
    // record an open job
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "first", status: "open", dueAt: 0 }]);

    // pass each open job, leaving it open, or follow it until stopped
    const events: string[] = [];
    const passing = (name: string, label: string, reads: readonly Watch[] = []) => {
        const controller: Controller<typeof job> = {
            name,
            table: job,
            when: { status: "open" },
            reads,
            reconcile: async (rows) => {
                events.push(`${label} ${nth(rows, 0).id}`);
            },
        };

        return controller;
    };
    const removed: Controller<typeof job> = {
        name: "removed",
        table: job,
        when: { status: "open" },
        follow: async (rows, { signal, synced }) => {
            synced();
            await waitAborted(signal);
            events.push(`removed ${nth(rows, 0).id} stopped`);
        },
    };

    // run the kept and removed jobs
    const loop = new ControlLoop(database, [
        { controllers: [passing("kept", "kept"), removed], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    const started = events.splice(0);

    // update to the kept job reading notes, and an added job
    const notes = { table: note, fields: ["scope"], on: { scope: "scope" } };
    loop.update([
        {
            controllers: [passing("kept", "rebuilt", [notes]), passing("added", "added")],
            projections: [],
            cursors: [],
        },
    ]);
    await loop.idle();
    const updated = events.splice(0).toSorted();

    // open another job, then write a note of the jobs' space
    await write([{ id: "second", status: "open", dueAt: 0 }]);
    await loop.idle();
    const opened = events.splice(0).toSorted();
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "note", scope: "space" }).execute(),
    );
    await loop.idle();
    const noted = events.splice(0).toSorted();
    await tasks.close();

    // list the kept job once, run its new definition, add one job and stop the removed one
    expect({ started, updated, opened, noted }).toEqual({
        started: ["kept first"],
        updated: ["added first", "removed first stopped"],
        opened: ["added second", "rebuilt second"],
        noted: ["rebuilt first", "rebuilt second"],
    });
});

test("update a set again at each step of its activation", async () => {
    // record an open job
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "first", status: "open", dueAt: 0 }]);

    // add a set, then the same set built again some turns later
    const outcomes: string[] = [];
    for (let turns = 0; turns < 40; turns += 1) {
        const loop = new ControlLoop(database, []);
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        const passed: string[] = [];
        const build = () => ({
            controllers: [
                {
                    name: "pass",
                    table: job,
                    when: { status: "open" },
                    reconcile: async (rows: readonly { readonly id: string }[]) => {
                        passed.push(nth(rows, 0).id);
                    },
                },
            ],
            projections: [],
            cursors: [],
            activation: async () => {},
            position: `set ${String(turns)}`,
        });
        loop.update([build()]);
        for (let turn = 0; turn < turns; turn += 1) {
            await Promise.resolve();
        }
        loop.update([build()]);
        await simulation.until(() => passed.length > 0);
        await loop.idle();
        await tasks.close();
        outcomes.push(passed.join(" "));
    }

    // pass the job once, whenever the second update came
    expect(new Set(outcomes)).toEqual(new Set(["first"]));
});

test("list a kept controller again once its condition changes", async () => {
    // record an open and a done job
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([
        { id: "open", status: "open", dueAt: 0 },
        { id: "done", status: "done", dueAt: 0 },
    ]);

    // pass the jobs of one status, leaving them as they are
    const passed: string[] = [];
    const passing = (status: string): Controller<typeof job> => ({
        name: "job",
        table: job,
        when: { status },
        reconcile: async (rows) => {
            passed.push(nth(rows, 0).id);
        },
    });
    const loop = new ControlLoop(database, [
        { controllers: [passing("open")], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    const before = passed.splice(0);

    // update the job to the done ones, listing it again
    loop.update([{ controllers: [passing("done")], projections: [], cursors: [] }]);
    await loop.idle();
    const after = passed.splice(0);
    await tasks.close();
    expect({ before, after }).toEqual({ before: ["open"], after: ["done"] });
});

test("read a cursor's batch without a scan", async () => {
    // place a cursor of two tables, and append less than its batch
    const { database } = await openJobs(testSimulation(), [note, lock]);
    const tables = [note, lock];
    await database.log.place({ name: "note-scan", tables }, Number.MAX_SAFE_INTEGER);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "a", scope: "a" }).execute(),
    );

    // record the statements that read when its batch is due
    const all = vi.spyOn(DatabaseConnection.prototype, "all");
    onTestFinished(() => void vi.restoreAllMocks());
    const cursor: Cursor = {
        name: "note-scan",
        tables,
        batch: { age: 1000, size: 3 },
        take: async () => {},
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    await tasks.close();

    // expect both of them to seek
    const statements = new Map(
        all.mock.calls.map(([statement]) => [
            render(statement, database.dialect, database.state).text,
            statement,
        ]),
    );
    const reads = [...statements].filter(([statement]) => statement.includes("AS place"));
    const plan = await planOf(
        database,
        reads.map(([, statement]) => statement),
    );
    const seek =
        database.dialect === "sqlite"
            ? "SEARCH entry USING COVERING INDEX __destack_log_table (table=? AND sequence>?)"
            : "->  Index Only Scan using __destack_log_table on __destack_log entry";
    expect(plan.filter((step) => step.includes("entry"))).toEqual([seek, seek]);
});

test("take a cursor again once its version changes", async () => {
    // take a cursor over the notes at one version
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    const taken: string[] = [];
    const versioned = (version: string): Cursor => ({
        name: "note-cursor",
        tables: [note],
        version,
        take: async () => {
            taken.push(version);
        },
    });
    const loop = new ControlLoop(database, [
        { controllers: [], projections: [], cursors: [versioned("first")] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();

    // update it at the same version, then at another, taking it once more without a change
    loop.update([{ controllers: [], projections: [], cursors: [versioned("first")] }]);
    await loop.idle();
    loop.update([{ controllers: [], projections: [], cursors: [versioned("second")] }]);
    await loop.idle();
    await tasks.close();
    expect(taken).toEqual(["first", "second"]);
});

test("project every key again once a projection's version changes", async () => {
    // project a note at one version
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ id: "first", scope: "a" }),
    );
    const projected: string[] = [];
    const versioned = (version: string): Projection => ({
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "process",
        version,
        project: async (key) => {
            projected.push(`${key} ${version}`);
        },
    });
    const loop = new ControlLoop(database, [
        { controllers: [], projections: [versioned("first")], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();

    // update it at the same version, then at another
    loop.update([{ controllers: [], projections: [versioned("first")], cursors: [] }]);
    await loop.idle();
    loop.update([{ controllers: [], projections: [versioned("second")], cursors: [] }]);
    await loop.idle();
    await tasks.close();
    expect(projected).toEqual(["a first", "a second"]);
});

test("take a removed job's lock again once its release ends", async () => {
    // run a job holding its lock
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    await write([{ id: "first", status: "open", dueAt: 0 }]);
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async () => {},
    };
    const set = { controllers: [controller], projections: [], cursors: [] };
    const loop = new ControlLoop(database, [set]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();

    // remove the job and add it back at once, then pass a new row
    loop.update([]);
    loop.update([set]);
    await write([{ id: "second", status: "open", dueAt: 0 }]);
    await loop.idle();
    const locks = await database.select({ name: lock.name }).from(lock);
    await tasks.close();

    // hold the job's lock after its release
    expect(locks).toEqual([{ name: "controller:job" }]);
});

test("continue a timed controller from its saved wake", async () => {
    // record a job due later
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const started = simulation.clock.now();
    await write([{ id: "later", status: "open", dueAt: started + 50 }]);

    // close each open job once due
    const reconciled: string[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open", dueAt: { lte: now } },
        reconcile: async (rows) => {
            for (const row of rows) {
                reconciled.push(row.id);
                await database.transaction((transaction) =>
                    transaction
                        .update(job)
                        .set({ status: "done" })
                        .where(eq(job.id, row.id))
                        .execute(),
                );
            }
        },
    };
    const start = async () => {
        const set = { controllers: [controller], projections: [], cursors: [], position: "set" };
        const loop = new ControlLoop(database, [set], { positionInterval: 0 });
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await tasks.close();
    };

    // pass nothing early, saving the job's wake with the set's position
    await start();
    const early = reconciled.splice(0);
    const saved = (await database.log.checkpointed(["set"])).get("set")?.jobs;

    // wake at the saved wake once due, and pass the job
    await simulation.jump(started + 50);
    await start();
    expect({ early, saved, late: reconciled }).toEqual({
        early: [],
        saved: { job: { wake: started + 50, due: {} } },
        late: ["later"],
    });
});

test("wake at the earliest branch", async () => {
    // keep jobs pending once done and due, or due a moment later when early
    await using simulation = testSimulation();
    const { database, world } = await openJobs(simulation, [ticket, job, lock]);
    const start = world.clock.now();
    const reconciled: [string, number][] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: {
            OR: [
                { dueAt: { lte: now }, status: "done" },
                { dueAt: { lt: now }, id: "early" },
            ],
        },
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            reconciled.push([id, world.clock.now() - start]);
            await database.transaction((transaction) =>
                transaction
                    .update(job)
                    .set({ dueAt: Number.MAX_SAFE_INTEGER })
                    .where(eq(job.id, id))
                    .execute(),
            );
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);

    // add the jobs once the loop runs, so each change sets its own wake
    await loop.idle();
    await database.transaction((transaction) =>
        transaction
            .insert(job)
            .values([
                { id: "early", scope: "space", status: "done", dueAt: start + 60_000 },
                { id: "late", scope: "space", status: "done", dueAt: start + 120_000 },
            ])
            .execute(),
    );

    // reconcile each at its own time
    await loop.idle();
    await simulation.jump(start + 60_000);
    await loop.idle();
    await simulation.jump(start + 120_000);
    await loop.idle();
    expect(reconciled).toEqual([
        ["early", 60_000],
        ["late", 120_000],
    ]);
});

test("delete expired rows", async () => {
    // store a challenge expiring now and one expiring in a minute
    await using simulation = testSimulation();
    const { database, world } = await openJobs(simulation, [challenge, lock]);
    const start = world.clock.now();
    await database.transaction((transaction) =>
        transaction
            .insert(challenge)
            .values([
                { id: "lapsed", expiresAt: start },
                { id: "fresh", expiresAt: start + 60_000 },
            ])
            .execute(),
    );
    const loop = new ControlLoop(database, [
        { controllers: [ControlLoop.expiry(challenge, database)], projections: [], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    const read = async () =>
        (await database.select().from(challenge)).map((row) => row.id).toSorted();

    // delete the lapsed one at once, and the fresh one a minute later
    await loop.idle();
    const first = await read();
    await simulation.jump(start + 60_000);
    await loop.idle();
    const second = await read();
    await tasks.close();
    expect({ first, second }).toEqual({ first: ["fresh"], second: [] });
});

test("relist after unlogged commits", async () => {
    // reconcile open tickets of an unlogged table
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [ticket, lock]);
    const reconciled: string[] = [];
    const controller: Controller<typeof ticket> = {
        name: "ticket",
        table: ticket,
        when: { status: "open" },
        reconcile: async (rows) => {
            const { id } = nth(rows, 0);
            reconciled.push(id);
            await database.update(ticket).set({ status: "done" }).where(eq(ticket.id, id));
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);
    await loop.idle();

    // reconcile a ticket written after the start
    await database.insert(ticket).values({ id: "first", status: "open" });
    await waitEqual(simulation, () => reconciled, ["first"]);
});

test("take a cursor after unlogged commits", async () => {
    // count the takes of a cursor over notes and unlogged tickets
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, ticket, lock]);
    let takes = 0;
    const cursor: Cursor = {
        name: "note-cursor",
        tables: [note, ticket],
        take: async () => {
            takes += 1;
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    running(loop);
    await loop.idle();
    const before = takes;

    // write a ticket
    await database.insert(ticket).values({ id: "first", status: "open" });
    await waitEqual(simulation, () => takes, before + 1);
    await loop.idle();
    expect(takes).toBe(before + 1);
});

test("reproject after compaction", async () => {
    // project the spaces with notes, resuming from the loop's position
    await using simulation = testSimulation();
    const { database, world } = await openJobs(simulation, [note, lock]);
    const append = (id: string, scope: string) =>
        database.transaction((transaction) =>
            transaction.insert(note).values({ id, scope }).execute(),
        );
    await append("first", "a");
    const projected: string[] = [];
    const projection: Projection = {
        name: "note-spaces",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async (key) => {
            projected.push(key);
        },
    };
    const start = async () => {
        const loop = new ControlLoop(
            database,
            [{ controllers: [], projections: [projection], cursors: [], position: "control" }],
            { positionInterval: 0 },
        );
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();

        return async () => {
            await tasks.close();
        };
    };
    await (
        await start()
    )();
    projected.splice(0);

    // note a second space while stopped
    await append("second", "b");

    // compact the log past the position's expired hold
    const expired = world.clock.now() + 8 * 24 * 60 * 60_000;
    await database.log.compact(expired, expired);

    // project both again
    const stop = await start();
    await stop();
    expect(projected.toSorted()).toEqual(["a", "b"]);
});

test("select reloaded tables by name", async () => {
    // reconcile open jobs read through a table a module loaded again defined
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation);
    const reconciled: string[] = [];
    const controller: Controller<typeof reloadedJob> = {
        name: "job",
        table: reloadedJob,
        when: { status: "open" },
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);
    await loop.idle();

    // reconcile a job written through the first definition
    await write([{ id: "first", status: "open", dueAt: 0 }]);
    await waitEqual(simulation, () => reconciled, ["first"]);
});

test("skip unread tables", async () => {
    // reconcile open jobs, and commit notes no controller reads
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation);
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        reconcile: async () => {},
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    running(loop);
    await loop.idle();

    // count each note commit's transaction and its insert alone, past the log's first compaction
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "first", scope: "space" }).execute(),
    );
    await loop.idle();
    const before = await Recording.read(simulation.telemetry);
    for (let index = 0; index < NOTE_COMMITS; index++) {
        await database.transaction((transaction) =>
            transaction
                .insert(note)
                .values({ id: `note-${index}`, scope: "space" })
                .execute(),
        );
        await yieldToEventLoop();
    }
    const statements = (await Recording.read(simulation.telemetry))
        .since(before)
        .count(TestDatabase.statements(database));
    expect(statements).toBe(2 * NOTE_COMMITS);
});

test("run timers between reconciliations", async () => {
    const { clock } = testHost();
    const storage = await TestDatabase.create([queuedJob, lock], {
        environment: testHost(),
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.insert(queuedJob).values(
        Array.from({ length: BURST_KEYS }, (_, index) => ({
            id: `job-${index}`,
            status: "open",
        })),
    );

    // record the reconciliations and the probe's ticks in the order they run
    const events: ("reconcile" | "tick")[] = [];
    const done = Promise.withResolvers<void>();
    const controller: Controller<typeof queuedJob> = {
        name: "queued-job",
        table: queuedJob,
        when: { status: "open" },
        reconcile: async (rows) => {
            // read the job a few times and work on it without yielding
            const [row] = rows;
            for (let read = 0; read < BURST_READS; read++) {
                await database
                    .select()
                    .from(queuedJob)
                    .where(eq(queuedJob.id, row?.id ?? ""));
            }
            const end = clock.now() + BURST_WORK_MILLISECONDS;
            while (clock.now() < end) {
                // occupy the thread as decoding does
            }

            // finish the burst at the last key
            events.push("reconcile");
            if (events.filter((event) => event === "reconcile").length === BURST_KEYS) {
                done.resolve();
            }
        },
    };

    // probe the event loop while the loop reconciles every key
    const probing = new AbortController();
    const probe = (async () => {
        // tick once per wait until the probe stops
        while (
            await clock.sleep(PROBE_MILLISECONDS, probing.signal).then(
                () => true,
                () => false,
            )
        ) {
            events.push("tick");
        }
    })();
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [controller], cursors: [] },
    ]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await done.promise;
    probing.abort();
    await probe;
    await tasks.close();

    // tick between reconciliations after the first two, which share the turn the listing woke
    const reconciled = events.flatMap((event, index) => (event === "reconcile" ? [index] : []));
    const interleaved = reconciled
        .slice(1)
        .filter((at, index) => events.slice(reconciled[index], at).includes("tick"));
    expect([reconciled.length, interleaved.length]).toEqual([BURST_KEYS, BURST_KEYS - 2]);
});

test("fail a cursor passing without moving its checkpoint", async () => {
    // run a claimed cursor whose passes never move its checkpoint, with the clock standing still
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [note, lock]);
    let passes = 0;
    const cursor: Cursor = {
        name: "stuck-cursor",
        tables: [note],
        isClaimed: true,
        take: async () => {
            passes += 1;
        },
    };
    const loop = new ControlLoop(database, [
        { projections: [], controllers: [], cursors: [cursor] },
    ]);
    const failure = await loop.run(new AbortController().signal).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // fail the loop once the key passed past the limit without progress
    expect({ failure, passes }).toEqual({
        failure: `control loop of '${database.state.name}' is broken: 'stuck-cursor ' passed 100 times without the clock moving, woken by '1 start, 100 page'`,
        passes: 100,
    });
});

test("save no position of an untouched set", async () => {
    // run two positioned sets watching different tables
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [job, note, lock]);
    const jobs: Controller<typeof job> = {
        name: "jobs",
        table: job,
        when: { status: "open" },
        reconcile: async () => {},
    };
    const notes: Projection = {
        name: "notes",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async () => {},
    };
    const loop = new ControlLoop(
        database,
        [
            { controllers: [jobs], projections: [], cursors: [], position: "jobs-set" },
            { controllers: [], projections: [notes], cursors: [], position: "notes-set" },
        ],
        { positionInterval: 0 },
    );
    running(loop);
    await loop.idle();

    // commit a note: only notes-set advances, jobs-set stays at its initial sequence
    const initial = await database.log.checkpointed(["jobs-set", "notes-set"]);
    await database.transaction((transaction) =>
        transaction.insert(note).values({ id: "n1", scope: "a" }).execute(),
    );
    await loop.idle();
    const after = await database.log.checkpointed(["jobs-set", "notes-set"]);

    expect({
        jobsMoved: after.get("jobs-set")?.sequence !== initial.get("jobs-set")?.sequence,
        notesMoved:
            (after.get("notes-set")?.sequence ?? 0) > (initial.get("notes-set")?.sequence ?? 0),
    }).toEqual({ jobsMoved: false, notesMoved: true });
});

test("list a set again once a release adds a table to its position", async () => {
    // save a set watching notes alone while an open job already exists
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation, [job, note, lock]);
    await write([{ id: "existing", status: "open", dueAt: 0 }]);
    const notes: Projection = {
        name: "notes",
        key: "scope",
        reads: [{ table: note, fields: ["scope"], on: { scope: "scope" } }],
        all: [{ table: note, column: "scope" }],
        result: "rows",
        project: async () => {},
    };
    const first = new ControlLoop(
        database,
        [{ controllers: [], projections: [notes], cursors: [], position: "app-set" }],
        { positionInterval: 0 },
    );
    const firstTasks = new TaskGroup();
    firstTasks.run((signal) => first.run(signal));
    await first.idle();
    await firstTasks.close();

    // start a second loop whose same position adds the job controller
    const reconciled: string[] = [];
    const jobs: Controller<typeof job> = {
        name: "jobs",
        table: job,
        when: { status: "open" },
        reconcile: async (rows) => {
            reconciled.push(nth(rows, 0).id);
        },
    };
    const second = new ControlLoop(
        database,
        [{ controllers: [jobs], projections: [notes], cursors: [], position: "app-set" }],
        { positionInterval: 0 },
    );
    running(second);
    await second.idle();

    expect(reconciled).toEqual(["existing"]);
});

test("leave out rows that a blocking watch reaches", async () => {
    // fill a page with blocked jobs, before five free ones
    await using simulation = testSimulation();
    const { database, write } = await openJobs(simulation, [job, message, lock]);
    const ids = Array.from({ length: 1005 }, (_, index) => `job-${String(index).padStart(4, "0")}`);
    await write(ids.map((id) => ({ id, status: "open", dueAt: 0 })));
    const blocked = ids.slice(0, 1000);
    await database.transaction((transaction) =>
        transaction
            .insert(message)
            .values(blocked.map((id) => ({ id: `message-${id}`, job: id, text: "unsent" })))
            .execute(),
    );

    // finish the open jobs of the space
    const passes: number[] = [];
    const controller: Controller<typeof job> = {
        name: "job",
        table: job,
        when: { status: "open" },
        by: ["scope"],
        reads: [
            {
                table: message,
                on: { id: "job" },
                where: { text: "unsent" },
                fields: ["text"],
                isBlocking: true,
            },
        ],
        reconcile: async (rows) => {
            passes.push(rows.length);
            const finished = rows.map(({ id }) => id);
            await database.transaction((transaction) =>
                transaction
                    .update(job)
                    .set({ status: "done" })
                    .where(inArray(job.id, finished))
                    .execute(),
            );
        },
    };
    const loop = new ControlLoop(database, [
        { controllers: [controller], projections: [], cursors: [] },
    ]);
    running(loop);
    await loop.idle();
    const free = [...passes];

    // free one by a change, and one by a removal
    await database.transaction((transaction) =>
        transaction
            .update(message)
            .set({ text: "sent" })
            .where(eq(message.job, nth(blocked, 0)))
            .execute(),
    );
    await loop.idle();
    await database.transaction((transaction) =>
        transaction
            .delete(message)
            .where(eq(message.job, nth(blocked, 1)))
            .execute(),
    );
    await loop.idle();
    expect({ free, passes }).toEqual({ free: [5], passes: [5, 1, 1] });

    // read the messages of each job by their index in SQLite
    if (database.dialect === "sqlite") {
        const where = ControlLoop.matching(controller, { scope: "space" }, {});
        const steps = await database.transaction((transaction) =>
            transaction.execute(
                sql`EXPLAIN QUERY PLAN SELECT * FROM ${job} WHERE ${where}`,
                schema.looseObject({ detail: schema.string() }),
            ),
        );
        expect(steps.at(-1)?.detail).toBe(
            "SEARCH destack__db__controller_message USING INDEX destack__db__controller_message_job (job=?)",
        );
    }
});

test("refuse a blocking watch without a direct reference", async () => {
    // declare a controller of jobs that such a watch blocks
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation, [job, message, lock]);
    const declare = (watch: Partial<Watch>) => () =>
        new ControlLoop(database, [
            {
                projections: [],
                controllers: [
                    {
                        name: "job",
                        table: job,
                        when: { status: "open" },
                        reads: [{ table: message, fields: [], isBlocking: true, ...watch }],
                        reconcile: async () => {},
                    },
                ],
                cursors: [],
            },
        ]);

    // refuse one without keys, and one of the same table
    expect(declare({})).toThrow(
        "job 'job' cannot leave out rows by 'destack__db__controller_message': must be a controller watching another table by 'on' alone",
    );
    expect(declare({ table: job, on: { id: "id" } })).toThrow(
        "job 'job' cannot leave out rows by 'destack__db__controller_job': must be a controller watching another table by 'on' alone",
    );
    expect(declare({ on: { id: "job" } })).not.toThrow();
});

test("refuse a watch of a missing column", async () => {
    // declare a controller of jobs that watches them
    await using simulation = testSimulation();
    const { database } = await openJobs(simulation);
    const declare = (watch: Partial<Watch>) => () =>
        new ControlLoop(database, [
            {
                projections: [],
                controllers: [
                    {
                        name: "job",
                        table: job,
                        when: { id: { isNotNull: true } },
                        reads: [{ table: job, fields: [], ...watch }],
                        reconcile: async () => {},
                    },
                ],
                cursors: [],
            },
        ]);

    // refuse the name in a field, a condition and either side of the keys
    const refusal =
        "job 'job' reads fields 'owner' that table 'destack__db__controller_job' does not log";
    expect(declare({ fields: ["owner"] })).toThrow(refusal);
    expect(declare({ where: { owner: { id: "ada" } } })).toThrow(refusal);
    expect(declare({ on: { id: "owner" } })).toThrow(refusal);
    expect(declare({ on: { owner: "id" } })).toThrow(refusal);
    expect(declare({ where: { id: "ada" }, on: { id: "id" } })).not.toThrow();
});
