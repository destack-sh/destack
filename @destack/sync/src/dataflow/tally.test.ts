import { expect, test } from "@destack/test";
import { type Change, defineTable, eq, json, sql, text } from "@destack/db";
import { schema } from "@destack/schema";
import { type Audience, EVERYONE, Invalidation } from "../feed/audience.ts";
import { Feed } from "../feed/feed.ts";
import type { Query } from "../query/query.ts";
import { note, open, task, until, START } from "../test/fixture.ts";
import { Dataflow } from "./dataflow.ts";
import { Run } from "./run.ts";
import { testSimulation } from "@destack/test/world";

/** Memos with a JSON column of any keys. */
const memo = defineTable(
    "memo",
    {
        /** The memo's identity. */
        id: text("id").primaryKey(),
        /** The folder the memo lives in. */
        scope: text("scope").notNull(),
        /** The values of the memo's properties. */
        properties: json("properties", schema.record(schema.string(), schema.json())).notNull(),
    },
    { log: {} },
);

/** The distinct ranks of the one measured group. */
const RANKS = 40;

test("measure distinct-value extremes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // store one group of tasks with distinct ranks, the highest measured
    const database = await open({ simulation });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(task).values(
                Array.from({ length: RANKS }, (_, rank) => ({
                    id: `t${rank}`,
                    scope: "inbox",
                    projectId: null,
                    state: "open",
                    rank,
                    points: null,
                    title: null,
                    isSecret: false,
                })),
            ),
    );
    const feed = new Feed(database, [task], {});
    const query: Query = {
        table: task,
        scopes: ["inbox"],
        aggregate: {
            groupBy: ["state"],
            values: { high: { function: "max", column: "rank" } },
        },
    };
    const pages = feed.subscribe({ query }, undefined, AbortSignal.timeout(5000));
    await until(pages, (page) => page.complete);
    const dataflow = () => feed.inspect().evaluations[0]?.dataflows[0];

    // read the runs ended since the last read, from the snapshot's on, each as its changes and statements
    const runs = () =>
        simulation.telemetry.spans.filter((span) =>
            ["destack.dataflow.hydrate", "destack.dataflow.step"].includes(span.name),
        );
    let seen = 0;
    const ended = () => {
        const fresh = runs().slice(seen);
        seen += fresh.length;

        return fresh.map((span) => [
            span.attributes["destack.dataflow.changed"],
            span.attributes["db.client.operation.count"] ?? 0,
        ]);
    };

    // delete a task, listing each run's changes and statements until its page has the new extreme
    const remove = async (rank: number) => {
        await database.transaction(
            async (transaction) => await transaction.delete(task).where(eq(task.id, `t${rank}`)),
        );
        const [page] = (await until(pages, (read) => read.complete)).slice(-1);

        return {
            runs: ended(),
            high: page?.results?.[0]?.values?.["high"],
        };
    };

    // delete a counted value, its run finishing the snapshot's, then the extreme twice
    const removed = await remove(10);
    const size = dataflow()?.size;
    const first = await remove(RANKS - 1);
    const second = await remove(RANKS - 2);
    expect({
        size,
        counted: dataflow()?.size,
        // read the group's extreme at the snapshot, its values at the first loss, and nothing else
        runs: [removed.runs, first.runs, second.runs],
        high: [first.high, second.high],
    }).toEqual({
        size: 1,
        counted: 1 + RANKS - 3,
        runs: [
            [
                [0, 1],
                [1, 0],
            ],
            [[1, 1]],
            [[1, 0]],
        ],
        high: [RANKS - 2, RANKS - 3],
    });
});

test.each(["sqlite", "postgresql"] as const)(
    "count rows by a key of a JSON column in %s",
    async (dialect) => {
        // store notes with a stage, one without and one with none
        const simulation = testSimulation({ seed: 1, start: START });
        const database = await open({ simulation, dialect, tables: [memo] });
        await database.transaction(
            async (transaction) =>
                await transaction.insert(memo).values([
                    { id: "a", scope: "inbox", properties: { stage: "draft" } },
                    { id: "b", scope: "inbox", properties: { stage: "draft" } },
                    { id: "c", scope: "inbox", properties: { stage: true } },
                    { id: "d", scope: "inbox", properties: { stage: null } },
                    { id: "e", scope: "inbox", properties: {} },
                ]),
        );
        const feed = new Feed(database, [memo], {});
        const query: Query = {
            table: memo,
            scopes: ["inbox"],
            aggregate: { groupBy: ["properties.stage"], values: { count: { function: "count" } } },
        };
        const pages = feed.subscribe({ query }, undefined, AbortSignal.timeout(5000));
        const counted = async () => {
            const page = (await until(pages, (read) => read.complete)).at(-1);

            return new Map(
                page?.results?.map(({ group, values }) => [
                    group?.["properties.stage"],
                    values?.["count"],
                ]),
            );
        };

        // count them, then move a note between groups
        const before = await counted();
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(memo)
                    .set({ properties: { stage: "final" } })
                    .where(eq(memo.id, "a")),
        );
        expect([before, await counted()]).toEqual([
            new Map<unknown, number>([
                ["draft", 2],
                [true, 1],
                [null, 2],
            ]),
            new Map<unknown, number>([
                ["draft", 1],
                ["final", 1],
            ]),
        ]);
    },
);

test.each(["sqlite", "postgresql"] as const)(
    "count rows by a boolean column in %s",
    async (dialect) => {
        // store two secret tasks and a public one
        const simulation = testSimulation({ seed: 1, start: START });
        const database = await open({ simulation, dialect });
        const stored = {
            scope: "inbox",
            projectId: null,
            state: "open" as const,
            rank: 1,
            points: null,
            title: null,
        };
        await database.transaction(
            async (transaction) =>
                await transaction.insert(task).values([
                    { ...stored, id: "t1", isSecret: true },
                    { ...stored, id: "t2", isSecret: true },
                    { ...stored, id: "t3", isSecret: false },
                ]),
        );
        const feed = new Feed(database, [task], {});
        const query: Query = {
            table: task,
            scopes: ["inbox"],
            aggregate: { groupBy: ["isSecret"], values: { count: { function: "count" } } },
        };
        const pages = feed.subscribe({ query }, undefined, AbortSignal.timeout(5000));
        const counted = async () =>
            (await until(pages, (read) => read.complete))
                .at(-1)
                ?.results?.map(({ group, values }) => [group?.["isSecret"], values?.["count"]])
                .toSorted();

        // count them, then publish a task
        const before = await counted();
        await database.transaction(
            async (transaction) =>
                await transaction.update(task).set({ isSecret: false }).where(eq(task.id, "t1")),
        );
        expect([before, await counted()]).toEqual([
            [
                [false, 1],
                [true, 2],
            ],
            [
                [false, 2],
                [true, 1],
            ],
        ]);
    },
);

test("count a revoked task", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // grant t1 and t2, then revoke t2
    const database = await open({ simulation });
    const grant = {
        title: "grant",
        scope: "grants",
        subtitle: null,
        views: 0n,
        labels: [],
        editedAt: 0,
    };
    const opened = {
        scope: "inbox",
        projectId: null,
        state: "open" as const,
        rank: 1,
        points: null,
        title: null,
        isSecret: false,
    };
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values([
            { ...opened, id: "t1" },
            { ...opened, id: "t2" },
        ]);
        await transaction.insert(note).values([
            { ...grant, id: "t1" },
            { ...grant, id: "t2" },
        ]);
    });
    const position = await database.log.position();
    await database.transaction(
        async (transaction) => await transaction.delete(note).where(eq(note.id, "t2")),
    );

    // match the granted tasks, deciding each by the old grants
    const granted = sql`${task.id} IN (SELECT ${note.id} FROM ${note})`;
    const audience: Audience = {
        ...EVERYONE,
        watches: () => [{ table: note, scopes: ["grants"] }],
        candidates: async (table, extent) =>
            extent === "all" ? sql`false` : table === task ? granted : "all",
        readable: async (table) => (table === task ? granted : sql`true`),
        visible: async (table, rows, at) => {
            const grants = await database.log.at(at).read(note).findMany({});
            const ids = new Set(grants.map((row) => row.id));

            return new Set(
                rows.flatMap((row, index) =>
                    table !== task || ids.has(schema.string().parse(row["id"])) ? [index] : [],
                ),
            );
        },
        key: "granted",
        invalidates: async (changes: readonly Change[]) => ({
            ...Invalidation.none,
            all: changes.filter((change) => change.table === note),
        }),
    };

    // count the open tasks
    const query: Query = {
        table: task,
        scopes: ["inbox"],
        aggregate: { groupBy: ["state"], values: { tasks: { function: "count" } } },
    };
    const dataflow = new Dataflow(
        { query },
        { audience, database, changesThrough: Dataflow.changesThrough(database) },
    );
    const run = new Run(database, position, audience);
    const batches = await dataflow.hydrate(run);
    while ((await batches.next()).done !== true) {
        // count every batch
    }
    expect([...run.patch.results.values()].map((result) => result.values)).toEqual([{ tasks: 2 }]);
});

test("count a granted task", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // grant t1, then t2
    const database = await open({ simulation });
    const grant = {
        title: "grant",
        scope: "grants",
        subtitle: null,
        views: 0n,
        labels: [],
        editedAt: 0,
    };
    const opened = {
        scope: "inbox",
        projectId: null,
        state: "open" as const,
        rank: 1,
        points: null,
        title: null,
        isSecret: false,
    };
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values([
            { ...opened, id: "t1" },
            { ...opened, id: "t2" },
        ]);
        await transaction.insert(note).values([{ ...grant, id: "t1" }]);
    });
    const position = await database.log.position();
    await database.transaction(
        async (transaction) => await transaction.insert(note).values([{ ...grant, id: "t2" }]),
    );

    // match the granted tasks exactly, deciding a changed grant's task by the old grants
    const granted = sql`${task.id} IN (SELECT ${note.id} FROM ${note})`;
    const audience: Audience = {
        ...EVERYONE,
        watches: () => [{ table: note, scopes: ["grants"] }],
        candidates: async (table, extent) =>
            extent === "some" && table === task ? granted : "all",
        readable: async (table) => (table === task ? granted : sql`true`),
        visible: async (table, rows, at) => {
            const grants = await database.log.at(at).read(note).findMany({});
            const ids = new Set(grants.map((row) => row.id));

            return new Set(
                rows.flatMap((row, index) =>
                    table !== task || ids.has(schema.string().parse(row["id"])) ? [index] : [],
                ),
            );
        },
        key: "granted",
        invalidates: async (changes: readonly Change[]) => {
            const ids = changes
                .filter((change) => change.table === note)
                .map((change) => schema.string().parse(change.key["id"]));
            const rows =
                ids.length === 0 ? undefined : async () => new Map([[task, { id: { in: ids } }]]);

            return { ...Invalidation.none, rows };
        },
    };

    // count the open tasks
    const query: Query = {
        table: task,
        scopes: ["inbox"],
        aggregate: { groupBy: ["state"], values: { tasks: { function: "count" } } },
    };
    const dataflow = new Dataflow(
        { query },
        { audience, database, changesThrough: Dataflow.changesThrough(database) },
    );
    const run = new Run(database, position, audience);
    const batches = await dataflow.hydrate(run);
    while ((await batches.next()).done !== true) {
        // count every batch
    }
    expect([...run.patch.results.values()].map((result) => result.values)).toEqual([{ tasks: 1 }]);
});
