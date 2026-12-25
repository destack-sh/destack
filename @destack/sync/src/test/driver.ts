import { type Condition, eq, Expression, type Table, type LogPosition } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Scenario, SetStep } from "@destack/scenario";
import { Simulation } from "@destack/environment/simulation";
import { type JsonValue, present } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import { Replica } from "../replica/replica.ts";
import type { Query } from "../query/index.ts";
import { comment, open, openReplica, project, relations, task } from "./fixture.ts";
import { Feed } from "../feed/feed.ts";
import { ConditionAudience } from "../feed/test/audience.ts";
import {
    type FeedObservation,
    type FeedStep,
    feedInteraction,
    type QuerySet,
} from "../scenario/interaction.ts";
import {
    AUDIENCE,
    EVERYTHING,
    FILTERS,
    LOOKUPS,
    PATHS,
    TALLIES,
    TREE,
    WINDOWS,
} from "../feed/test/query.ts";
import { Random } from "../feed/test/random.ts";
import { Follower } from "../feed/test/replica.ts";
import { Workload } from "../feed/test/workload.ts";

/** The most subscribers a feed world's feed serves, its largest scenario's. */
const SUBSCRIBERS = 1000;

/** The seed of a feed world's simulation and of its random writes. */
const SEED = 1;

/** The rows one filing insert writes, well within every parameter budget. */
const FILING_ROWS = 500;

/** The query sets by the name a scenario follows them by. */
const QUERY_SETS: Readonly<Record<QuerySet, Readonly<Record<string, Query>>>> = {
    "filters-windows": { ...FILTERS, ...WINDOWS },
    snapshot: { ...FILTERS, ...WINDOWS, ...TREE, ...TALLIES, ...PATHS },
    lookups: LOOKUPS,
    everything: EVERYTHING,
    discussed: {
        discussed: {
            table: task,
            scopes: ["inbox"],
            relations,
            extras: { comments: Expression.rollup("count", "comments") },
            orderBy: { comments: "desc" },
            limit: 10,
        },
    },
};

/** A driver that plays feed scenarios over a database, its feed and subscribers in a world. */
export class FeedDriver implements Driver<FeedStep, FeedObservation> {
    /** The interaction the driver plays. */
    static readonly interaction = feedInteraction;
    /** The settings its worlds run with: the test database's. */
    static readonly configuration = {};
    /** Reach a scenario's start by restoring its `from`'s world image. */
    static readonly from = "image";
    /** Leave examples to a rendering driver. */
    static readonly isRendering = false;
    /** Play one scenario at a time. */
    static readonly isConcurrent = false;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {};

    /** The world. */
    readonly simulation: Simulation;
    /** The written database. */
    readonly #source: DatabaseConnection;
    /** The feed of its log. */
    readonly #feed: Feed;
    /** The random writes. */
    readonly #workload: Workload;
    /** The random picks of commented tasks. */
    readonly #random = new Random(SEED);
    /** The followers, in starting order. */
    readonly #followers: Follower[] = [];
    /** The log sequence each direct subscriber completed last. */
    readonly #subscribed: (number | undefined)[] = [];
    /** Stops the direct subscribers. */
    readonly #subscribing = new AbortController();
    /** The direct subscribers' loops. */
    readonly #subscriptions: Promise<void>[] = [];
    /** Resolves when a direct subscriber completes a page. */
    #progress = Promise.withResolvers<void>();
    /** The failure that ended a direct subscriber, none while all run. */
    #failure: unknown = undefined;
    /** The rows the last snapshot held. */
    #snapshot = 0;
    /** The persistent replica database reused across incremental resume steps. */
    #replica: { readonly replica: Replica; readonly database: DatabaseConnection } | undefined;
    /** The writes taken so far, numbering each. */
    #writes = 0;

    /** Take a started world and its feed. */
    constructor(simulation: Simulation, source: DatabaseConnection) {
        // keep the world and database, and feed its log to every subscriber
        this.simulation = simulation;
        this.#source = source;
        this.#feed = new Feed(source, Workload.tables, { subscribers: SUBSCRIBERS });
        this.#workload = new Workload(new Random(SEED));
    }

    /** Start a world with a database of the project's tables. */
    static async start(_scenario: Scenario, simulation: Simulation): Promise<FeedDriver> {
        return new FeedDriver(simulation, await open({ simulation }));
    }

    /** Take one step, until every follower and subscriber has it. */
    async act(step: SetStep | FeedStep): Promise<void> {
        // write random rows
        if ("seed" in step) {
            await this.#workload.seed(this.#source, step.seed);
        }
        // file open tasks, in a project when named
        else if ("file" in step) {
            await this.#file(step.file, step.project);
        }
        // start followers until each has the rows
        else if ("follow" in step) {
            await this.#follow(step.follow, step.followers, step.audiences);
        }
        // subscribe directly until each subscriber completes
        else if ("subscribe" in step) {
            await this.#subscribe(step.subscribe, step.subscribers);
        }
        // write rows while disconnected, then resume a replicated follower until caught up
        else if ("replicate" in step && step.writes !== undefined) {
            if (this.#replica === undefined) {
                const database = await openReplica({ simulation: this.simulation });
                const replica = new Replica({
                    name: "replica",
                    scope: "inbox",
                    tables: Workload.tables,
                });
                const initial = new Follower(
                    this.#feed,
                    QUERY_SETS[step.replicate],
                    Workload.tables,
                    {
                        audience: AUDIENCE,
                        replica: { replica, database },
                    },
                );
                initial.start();
                await initial.wait(await this.#source.log.position());
                await initial.stop();
                this.#replica = { replica, database };
            }

            // commit writes while no follower runs, then catch up from the saved replica position
            for (let index = 0; index < step.writes; index += 1) {
                await this.#workload.write(this.#source);
            }
            const resumed = new Follower(this.#feed, QUERY_SETS[step.replicate], Workload.tables, {
                audience: AUDIENCE,
                replica: this.#replica,
            });
            resumed.start();
            await resumed.wait(await this.#source.log.position());
            await resumed.stop();
            this.#snapshot = resumed.replica.rows.size;
        }
        // snapshot into a new follower's memory, or a new replica database
        else if ("snapshot" in step || "replicate" in step) {
            const queries = "snapshot" in step ? step.snapshot : step.replicate;
            const database =
                "replicate" in step
                    ? await openReplica({ simulation: this.simulation })
                    : undefined;
            const replica = new Replica({
                name: "replica",
                scope: "inbox",
                tables: Workload.tables,
            });
            const follower = new Follower(this.#feed, QUERY_SETS[queries], Workload.tables, {
                audience: AUDIENCE,
                ...(database === undefined ? {} : { replica: { replica, database } }),
            });
            follower.start();
            await follower.wait(await this.#source.log.position());
            await follower.stop();
            this.#snapshot = follower.replica.rows.size;
        }
        // write a row, until everyone has it
        else if ("write" in step) {
            await this.#workload.write(this.#source);
            await this.#reached();
        }
        // rank a task anew by the write's number
        else if ("rank" in step) {
            const rank = this.#count() % 10;
            await this.#source.transaction(
                async (transaction) =>
                    await transaction.update(task).set({ rank }).where(eq(task.id, step.rank)),
            );
            await this.#reached();
        }
        // rename a project back and forth
        else if ("rename" in step) {
            const name = this.#count() % 2 === 0 ? "x" : "a";
            await this.#source.transaction(
                async (transaction) =>
                    await transaction
                        .update(project)
                        .set({ name })
                        .where(eq(project.id, step.rename)),
            );
            await this.#reached();
        }
        // comment on one of the first tasks
        else if ("comment" in step) {
            const index = this.#count();
            await this.#source.transaction(
                async (transaction) =>
                    await transaction.insert(comment).values({
                        id: `c${index}`,
                        scope: "inbox",
                        taskId: `t${this.#random.integer(step.comment.among)}`,
                        position: index,
                    }),
            );
            await this.#reached();
        }
        // refuse the set step, as a feed world has no example properties
        else {
            throw new TypeError("a feed world takes no example properties");
        }
    }

    /** Count the rows the first follower holds or holds out of date, or the last snapshot held. */
    async observe(observation: FeedObservation): Promise<JsonValue> {
        // count the last snapshot's rows
        if (observation.count === "snapshot") {
            return this.#snapshot;
        }
        // count the first follower's rows
        else if (observation.count === "followed") {
            return present(this.#followers[0], "a follower").replica.rows.size;
        }
        // count the rows the first follower and a fresh snapshot of its queries disagree on
        else {
            const first = present(this.#followers[0], "a follower");
            const fresh = first.fresh();
            fresh.start();
            await fresh.wait(await this.#source.log.position());
            await fresh.stop();
            const keys = new Set([...first.replica.rows.keys(), ...fresh.replica.rows.keys()]);

            return [...keys].filter(
                (key) =>
                    JSON.stringify(first.replica.rows.get(key)) !==
                    JSON.stringify(fresh.replica.rows.get(key)),
            ).length;
        }
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** Stop the followers and subscribers, leaving the world to its owner. */
    async [Symbol.asyncDispose](): Promise<void> {
        // stop every reader before the world they read
        await Promise.all(this.#followers.map((follower) => follower.stop()));
        this.#subscribing.abort();
        await Promise.all(this.#subscriptions);
    }

    /** Number the next write. */
    #count(): number {
        this.#writes += 1;

        return this.#writes;
    }

    /** File open tasks in batches, in a project when named. */
    async #file(tasks: number, projectId: string | undefined): Promise<void> {
        // create the project first
        if (projectId !== undefined) {
            await this.#source.transaction(
                async (transaction) =>
                    await transaction
                        .insert(project)
                        .values({ id: projectId, scope: "inbox", name: "a" }),
            );
        }

        // insert the tasks a batch at a time
        for (let start = 0; start < tasks; start += FILING_ROWS) {
            const rows = Array.from(
                { length: Math.min(FILING_ROWS, tasks - start) },
                (_, index) => ({
                    id: `t${start + index}`,
                    scope: "inbox",
                    ...(projectId === undefined ? {} : { projectId }),
                    state: "open" as const,
                    rank: (start + index) % 10,
                    points: 1,
                    title: "work",
                    isSecret: false,
                }),
            );
            await this.#source.transaction(
                async (transaction) => await transaction.insert(task).values(rows),
            );
        }
    }

    /** Start followers of a query set, in distinct audiences when asked, until each has it. */
    async #follow(
        queries: QuerySet,
        followers: number,
        audiences: number | undefined,
    ): Promise<void> {
        // give each follower the shared audience, or one of the distinct ones
        const distinct = Array.from(
            { length: audiences ?? 0 },
            (_, index) =>
                new ConditionAudience(
                    new Map<Table, Condition>([[task, { id: { ne: `s${index}` } }]]),
                ),
        );
        const started = Array.from({ length: followers }, (_, index) => {
            const audience =
                audiences === undefined
                    ? AUDIENCE
                    : present(distinct[index % audiences], "an audience");

            return new Follower(this.#feed, QUERY_SETS[queries], Workload.tables, { audience });
        });
        for (const follower of started) {
            follower.start();
            this.#followers.push(follower);
        }

        // wait until each has the rows
        await this.#reached();
    }

    /** Subscribe to a query set's pages directly, recording each one's completed sequence. */
    async #subscribe(queries: QuerySet, subscribers: number): Promise<void> {
        // read each subscriber's pages until the world ends
        for (let index = 0; index < subscribers; index += 1) {
            const at = this.#subscribed.push(undefined) - 1;
            const pages = this.#feed.subscribe(
                QUERY_SETS[queries],
                undefined,
                this.#subscribing.signal,
                {
                    audience: AUDIENCE,
                },
            );
            this.#subscriptions.push(
                (async () => {
                    for await (const sent of pages) {
                        if (sent.complete) {
                            this.#subscribed[at] = sent.position.sequence;
                        }
                        this.#progress.resolve();
                    }
                })().catch((error: unknown) => {
                    // wake the waits with the failure, which the next wait throws
                    this.#failure = error;
                    this.#progress.resolve();
                }),
            );
        }

        // wait until each has the rows
        await this.#reached();
    }

    /** Wait until every follower and direct subscriber has the database's latest position. */
    async #reached(): Promise<void> {
        const position: LogPosition = await this.#source.log.position();
        await Promise.all(this.#followers.map((follower) => follower.wait(position)));
        while (
            this.#subscribed.some(
                (sequence) => sequence === undefined || sequence < position.sequence,
            )
        ) {
            await this.#progress.promise;
            this.#progress = Promise.withResolvers<void>();
            if (this.#failure !== undefined) {
                throw new Error("a subscriber failed", { cause: this.#failure });
            }
        }
    }
}
