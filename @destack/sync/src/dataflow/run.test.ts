import { sql } from "@destack/db";
import type { Simulation } from "@destack/environment/simulation";
import { present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { type Audience, EVERYONE } from "../feed/audience.ts";
import { ConditionAudience } from "../feed/test/audience.ts";
import type { Query } from "../query/query.ts";
import { note, open, relations, START, task } from "../test/fixture.ts";
import { Dataflow } from "./dataflow.ts";
import { Run } from "./run.ts";

/** An audience that sees the projects of tasks from rank 2 on. */
const AUDIENCE = new ConditionAudience(new Map(), new Map(), {
    guards: new Map([
        [task, { permission: "plan", columns: ["projectId"], where: { rank: { gte: 2 } } }],
    ]),
});

/** The first two tasks by rank. */
const FIRST: Query = {
    table: task,
    scopes: ["inbox"],
    relations,
    orderBy: { rank: "asc" },
    limit: 2,
};

/** The same tasks with their projects. */
const PLANNED: Query = { ...FIRST, with: { project: true } };

test("read the first rows under each query's permission", async () => {
    // store four tasks by rank
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(task).values(
                [0, 1, 2, 3].map((rank) => ({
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

    // read both queries at one position, each first once
    const read = async (queries: Readonly<Record<string, Query>>) => {
        const flow = new Dataflow(queries, {
            audience: AUDIENCE,
            database,
            changesThrough: Dataflow.changesThrough(database),
            isMaterialized: true,
        });
        await flow.load(await Run.latest(database, AUDIENCE));
        const ids = async (name: string) => (await flow.read(name)).map(({ row }) => row["id"]);

        return { first: await ids("first"), planned: await ids("planned") };
    };
    const expected = { first: ["t0", "t1"], planned: ["t2", "t3"] };
    expect([
        await read({ first: FIRST, planned: PLANNED }),
        await read({ planned: PLANNED, first: FIRST }),
    ]).toEqual([expected, expected]);
});

/** Grant three of four tasks, then only the other one, and read by the grants at each position. */
async function openGrants(simulation: Simulation) {
    // grant three of four tasks, then grant only the other one
    const database = await open({ simulation });
    const grant = {
        title: "grant",
        scope: "grants",
        subtitle: null,
        views: 0n,
        labels: [],
        editedAt: 0,
    };
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values(
            [0, 1, 2, 3].map((rank) => ({
                id: `t${rank}`,
                scope: "inbox",
                projectId: null,
                state: "open",
                rank,
                points: null,
                title: null,
                isSecret: false,
            })),
        );
        await transaction
            .insert(note)
            .values(["t0", "t2", "t3"].map((id) => Object.assign({ id }, grant)));
    });
    const past = database.log.at(await database.log.position());
    await database.transaction(async (transaction) => {
        await transaction.delete(note);
        await transaction.insert(note).values({ ...grant, id: "t1" });
    });

    // select by the grants now, and decide by the grants at the position
    const granted = sql`${task.id} IN (SELECT ${note.id} FROM ${note})`;
    const audience: Audience = {
        ...EVERYONE,
        watches: () => [{ table: note, scopes: ["grants"] }],
        candidates: async () => granted,
        visible: async (_table, rows, at) => {
            const grants = await database.log.at(at).read(note).findMany({});
            const ids = new Set(grants.map(({ id }) => id));

            return new Set(
                rows.flatMap((row, index) =>
                    ids.has(schema.string().parse(row["id"])) ? [index] : [],
                ),
            );
        },
        key: "granted",
    };

    return { database, past, audience };
}

test("read a past list by the access at the moment", async () => {
    // read the list as of the first grants
    const simulation = testSimulation({ seed: 1, start: START });
    const { database, past, audience } = await openGrants(simulation);
    const read = async () => {
        const flow = new Dataflow(
            { first: FIRST },
            {
                audience,
                database,
                changesThrough: Dataflow.changesThrough(database),
                isMaterialized: true,
            },
        );
        await flow.load(await Run.of(database, past, audience));

        return (await flow.read("first")).map(({ row }) => row["id"]);
    };
    expect(await read()).toEqual(["t0", "t2"]);

    // refuse the list once the log lost the grants it decides by
    const { sequence } = present(past.position, "the position");
    await database.log.compact(Number.MAX_SAFE_INTEGER, 0);
    expect(await refusal(read())).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        `changes after '${sequence}' not found: they were compacted, so list the tables again`,
    ]);
});

test("read the watched changes once per run", async () => {
    // load two past lists that decide by the grants in one run
    const simulation = testSimulation({ seed: 1, start: START });
    const { database, past, audience: granted } = await openGrants(simulation);
    const audience: Audience = {
        ...granted,
        visible: async (_table, rows) =>
            new Set(rows.flatMap((row, index) => (row["id"] === "t1" ? [] : [index]))),
    };
    const flow = new Dataflow(
        { first: FIRST, last: { ...FIRST, orderBy: { rank: "desc" } } },
        {
            audience,
            database,
            changesThrough: Dataflow.changesThrough(database),
            isMaterialized: true,
        },
    );
    const count = simulation.telemetry.spans.length;
    await flow.load(await Run.of(database, past, audience));

    // read the changed grants once for both lists
    const spans = simulation.telemetry.spans.slice(count);
    const lists = [await flow.read("first"), await flow.read("last")];
    expect({
        lists: lists.map((list) => list.map(({ row }) => row["id"])),
        reads: spans.filter((span) => span.name === "destack.log.read").length,
    }).toEqual({
        lists: [
            ["t0", "t2"],
            ["t3", "t2"],
        ],
        reads: 1,
    });
});
