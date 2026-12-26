import { expect, test } from "@destack/test";
import { Key, type Row, type Scalar, TABLE, type Table } from "@destack/db";
import type { TestDatabase } from "@destack/db/test";
import { Dataflow } from "../../dataflow/dataflow.ts";
import * as dataflow from "../../dataflow/run.ts";
import type { DatabaseConnection } from "@destack/db/database";
import { Feed } from "../feed.ts";
import type { Query } from "../../query/query.ts";
import { Replica } from "../../replica/replica.ts";
import { replicaResult } from "../../replica/table.ts";
import {
    comment,
    open,
    openReplica,
    page,
    project,
    tag,
    task,
    taskTag,
    START,
} from "../../test/fixture.ts";
import { Follower } from "./replica.ts";
import { evaluate, evaluateOnce, groupName, type SubscriberState } from "./oracle.ts";
import { type ConditionAudience, TimedAudience } from "./audience.ts";
import { AUDIENCE, NARROW_AUDIENCE } from "./query.ts";
import { Random } from "./random.ts";
import { Workload } from "./workload.ts";
import { testSimulation } from "@destack/test/world";

/** The tables the workload writes and subscribers replicate. */
const TABLES: readonly Table[] = [project, task, comment, tag, taskTag, page];

/** The bursts of writes that one-time reads follow. */
const READS = 10;

/** The writes before each one-time read, enough to link most tags. */
const READ_WRITES = 40;

/** The writes of each burst. */
const WRITES = 8;

/** The tasks and comments seeded before a moment that decides anew. */
const MOMENT_ROWS = 60;

/** The time until the moment. */
const MOMENT_MILLISECONDS = 60_000;

/** The longest a run may take, in milliseconds. */
const RUN_MILLISECONDS = 15_000;

/** The longest the run at scale may take, in milliseconds. */
const SCALE_RUN_MILLISECONDS = 30_000;

/** One random run of queries through bursts of writes, reconnects and reshapes. */
export interface Run {
    /** The queries followed first. */
    readonly queries: Readonly<Record<string, Query>>;
    /** The seed of the writes. */
    readonly seed: number;
    /** The bursts of writes. */
    readonly bursts: number;
    /** The bursts after which the subscriber reconnects from its position. */
    readonly reconnect: number;
    /** The queries the subscriber moves to halfway, when given. */
    readonly reshape?: Readonly<Record<string, Query>>;
    /** Whether the subscriber moves to them on its open stream, else by reconnecting. */
    readonly isReshapedInPlace?: boolean;
    /** The writes while the subscriber is away at each reconnect, none by default. */
    readonly away?: number;
    /** Whether the pages pass through a replica into a second database. */
    readonly isReplicated?: boolean;
    /** The tasks and comments inserted before following. */
    readonly seedRows?: number;
    /** The most rows one page reads, a few dozen to cross pages with few rows. */
    readonly pageSize?: number;
    /** The deciding audience. */
    readonly audience?: ConditionAudience;
}

/** Run each named run and match exactly what an oracle selects. */
export function followRuns(runs: Readonly<Record<string, Run>>): void {
    test.for(Object.entries(runs))(
        "match exactly what %s selects through random writes",
        { timeout: RUN_MILLISECONDS },
        ([, run]) => matchExactly(run),
    );
}

/** Run a run at scale. */
export function followAtScale(name: string, run: Run): void {
    test(
        `match exactly what ${name} selects through random writes`,
        { timeout: SCALE_RUN_MILLISECONDS },
        () => matchExactly(run),
    );
}

/** Build the seeded runs of some query sets. */
export function seededRuns(
    sets: Readonly<Record<string, Readonly<Record<string, Query>>>>,
): Record<string, Run> {
    return Object.fromEntries(
        Object.entries(sets).flatMap(([name, queries]) => [
            [`${name} (seed 5)`, { queries, seed: 5, bursts: 20, reconnect: 4 }],
            [`${name} (seed 11)`, { queries, seed: 11, bursts: 20, reconnect: 3, away: 12 }],
        ]),
    );
}

/** Follow a run's queries through random writes and match exactly what an oracle selects. */
async function matchExactly(run: Run): Promise<void> {
    // open the source and seed its rows on the run's one clock
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const feed = new Feed(
        source,
        TABLES,
        run.pageSize === undefined ? {} : { pageSize: run.pageSize },
    );
    const workload = new Workload(new Random(run.seed));
    if (run.seedRows !== undefined) {
        await workload.seed(source, run.seedRows);
    }

    // follow the queries
    const client = run.isReplicated === true ? await openReplica({ simulation }) : undefined;
    const replica = new Replica({ name: "replica", scope: "inbox", tables: TABLES });
    const audience = run.audience ?? AUDIENCE;
    const follower = new Follower(feed, run.queries, TABLES, {
        audience,
        ...(client === undefined ? {} : { replica: { replica, database: client } }),
    });
    follower.start();

    // write while the subscriber is away
    const away = async () => {
        for (let index = 0; index < (run.away ?? 0); index += 1) {
            await workload.write(source);
        }
    };

    // write bursts and match the oracle after each
    let queries = run.queries;
    for (let burst = 0; burst < run.bursts; burst += 1) {
        // write a burst and wait for it
        for (let index = 0; index < WRITES; index += 1) {
            await workload.write(source);
        }
        await follower.wait(await source.log.position());

        // seed more than a page of rows
        if (run.seedRows !== undefined) {
            expect(follower.replica.rows.size).toBeGreaterThan(feed.pageSize);
        }

        // match exactly the oracle's selection
        const expected = sorted(await evaluate(source, queries, audience));
        expect([burst, ...sorted(follower.replica)]).toEqual([burst, ...expected]);
        if (client !== undefined) {
            expect([burst, ...sorted(await replicated(client))]).toEqual([burst, ...expected]);
        }

        // reshape halfway and reconnect on the cadence
        if (run.reshape !== undefined && burst === Math.floor(run.bursts / 2)) {
            queries = run.reshape;
            if (run.isReshapedInPlace === true) {
                follower.reshape(queries);
            } else {
                await follower.reconnect(queries, away);
            }
        } else if (burst % run.reconnect === run.reconnect - 1) {
            await follower.reconnect(undefined, away);
        }
    }
    await follower.stop();
}

/** Resume before or after a moment that decides anew, and match exactly what an oracle selects. */
export function followMoments(
    sets: Readonly<Record<string, Readonly<Record<string, Query>>>>,
): void {
    const cases = Object.entries(sets).flatMap(([name, queries]) =>
        [true, false].map((isAway) => [name, isAway ? "away" : "resumed", queries] as const),
    );
    test.each(cases)("decide %s anew at a moment while %s", async (_name, state, queries) => {
        // follow the queries under an audience that sees fewer rows from a moment on
        const simulation = testSimulation({ seed: 1, start: START });
        const { clock } = simulation;
        const source = await open({ simulation });
        const feed = new Feed(source, TABLES);
        const workload = new Workload(new Random(3));
        await workload.seed(source, MOMENT_ROWS);
        const moment = clock.now() + MOMENT_MILLISECONDS;
        const audience = new TimedAudience(clock, moment, AUDIENCE, NARROW_AUDIENCE);
        const follower = new Follower(feed, queries, TABLES, { audience });
        follower.start();
        await follower.wait(await source.log.position());

        // resume after the moment or before it, without a write
        let sent = follower.replica.pages.length;
        await follower.reconnect(undefined, async () => {
            if (state === "away") {
                await simulation.jump(moment);
            }
            await audience.refresh();
        });
        const arrived = () => follower.replica.pages.at(-1)?.complete === true;
        const next = () => follower.replica.pages.length > sent && arrived();
        await simulation.until(next, MOMENT_MILLISECONDS);

        // pass the moment on the open stream
        if (state === "resumed") {
            sent = follower.replica.pages.length;
            await simulation.jump(moment);
            await simulation.until(next, MOMENT_MILLISECONDS);
        }

        // match the rows of the audience from the moment on
        const expected = sorted(await evaluate(source, queries, NARROW_AUDIENCE));
        expect(sorted(follower.replica)).toEqual(expected);
        await follower.stop();
    });
}

/** Read each query once after bursts of writes and match exactly what an oracle selects. */
export function readOnce(name: string, run: Pick<Run, "queries" | "seed" | "audience">): void {
    test(`read exactly what ${name} selects once`, { timeout: RUN_MILLISECONDS }, async () => {
        // write a burst, then read every query anew
        const source = await open({ simulation: testSimulation({ seed: 1, start: START }) });
        const workload = new Workload(new Random(run.seed));
        const audience = run.audience ?? AUDIENCE;
        for (let burst = 0; burst < READS; burst += 1) {
            for (let index = 0; index < READ_WRITES; index += 1) {
                await workload.write(source);
            }
            for (const [key, query] of Object.entries(run.queries)) {
                const expected = await evaluateOnce(source, query, audience);
                expect([burst, key, await selected(source, query, audience)]).toEqual([
                    burst,
                    key,
                    {
                        rows: expected.rows.map((row) => rowOf(query, row)),
                        results:
                            query.aggregate === undefined
                                ? {}
                                : Object.fromEntries(expected.results),
                    },
                ]);
            }
        }
    });
}

/** Read a query's rows or groups in a dataflow of its own. */
async function selected(
    source: TestDatabase["database"],
    query: Query,
    audience: ConditionAudience,
): Promise<{
    readonly rows: readonly Row[];
    readonly results: Readonly<Record<string, Readonly<Record<string, Scalar>>>>;
}> {
    // load the query at the latest position
    const changesThrough = Dataflow.changesThrough(source);
    const options = { audience, database: source, changesThrough, isMaterialized: true };
    const flow = new Dataflow({ query }, options);
    await flow.load(await dataflow.Run.latest(source, audience));

    // read its rows, or its groups by name
    if (query.aggregate === undefined) {
        const items = await flow.read("query");

        return { rows: items.map(({ row }) => rowOf(query, row)), results: {} };
    }
    const groups = (await flow.results("query")).map(
        ({ group, values }) => [groupName("query", group), values] as const,
    );

    return { rows: [], results: Object.fromEntries(groups) };
}

/** Take a row's key and computed values. */
function rowOf({ extras = {} }: Query, row: Row): Row {
    return Object.fromEntries(
        ["id", ...Object.keys(extras)].map((name) => [name, row[name] ?? null]),
    );
}

/** Sort some contents for comparison. */
function sorted(contents: SubscriberState): [Record<string, unknown>, Record<string, unknown>] {
    return [
        Object.fromEntries(
            [...contents.rows].toSorted(([left], [right]) => (left < right ? -1 : 1)),
        ),
        Object.fromEntries(
            [...contents.results].toSorted(([left], [right]) => (left < right ? -1 : 1)),
        ),
    ];
}

/** Read what a replica database has. */
async function replicated(database: DatabaseConnection): Promise<SubscriberState> {
    // read every replicated row
    const rows = new Map<string, Record<string, unknown>>();
    for (const table of TABLES) {
        for (const row of await database.select().from(table)) {
            rows.set(Key.name(table, row), table[TABLE].encodeLogged(row, []));
        }
    }

    // read every replicated group
    const results = new Map(
        (await database.select().from(replicaResult)).map((row) => [
            JSON.stringify(row.query) + row.group,
            row.values,
        ]),
    );

    return { rows, results };
}
