import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { ConditionAudience } from "../feed/test/audience.ts";
import type { Query } from "../query/query.ts";
import { open, relations, START, task } from "../test/fixture.ts";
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
