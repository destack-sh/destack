import { expect, test, vi } from "@destack/test";
import {
    eq,
    Expression,
    now,
    type Row,
    type Table,
    type Change,
    type LogPosition,
} from "@destack/db";
import { comment, first, note, open, project, relations, START, task } from "../test/fixture.ts";
import { type Audience, EVERYONE, Invalidation, Watch } from "./audience.ts";
import { Evaluation } from "./evaluation.ts";
import { Feed } from "./feed.ts";
import { Deadline } from "../query/time.ts";
import { Replica } from "../replica/replica.ts";
import type { Page, RowChange } from "../query/page.ts";
import { ConditionAudience } from "./test/audience.ts";
import { Random } from "./test/random.ts";
import { Workload } from "./test/workload.ts";
import { SimulatedClock } from "@destack/environment/simulation";
import { testSimulation } from "@destack/test/world";

/** An audience deciding by some conditions, then by others once it decides again. */
class SwitchingAudience implements Audience {
    /** List the tables whose changes decide visibility: none. */
    watches(): readonly Watch[] {
        return [];
    }
    /** The conditions deciding now. */
    #current: ConditionAudience;
    /** The conditions deciding once the audience decides again. */
    readonly #next: ConditionAudience;

    /** Decide by some conditions, then by others. */
    constructor(current: ConditionAudience, next: ConditionAudience) {
        this.#current = current;
        this.#next = next;
    }

    /** The name of the conditions deciding now. */
    get key(): string {
        return this.#current.key;
    }

    /** Match the candidates of a table's visible rows by the current conditions. */
    candidates(table: Table, extent: "some" | "all") {
        return this.#current.candidates(table, extent);
    }

    /** Match exactly the visible rows of a table by the current conditions. */
    readable(table: Table) {
        return this.#current.readable(table);
    }

    /** Show the rows the current conditions allow. */
    visible(table: Table, rows: readonly Row[]) {
        return this.#current.visible(table, rows);
    }

    /** List the columns either conditions may hide. */
    concealable(table: Table): readonly string[] {
        return [
            ...new Set([...this.#current.concealable(table), ...this.#next.concealable(table)]),
        ];
    }

    /** List no guards, as conditions hide columns. */
    guards(): readonly string[] {
        return [];
    }

    /** Hide the columns the current conditions hide. */
    conceals(table: Table, rows: readonly Row[]): Promise<readonly (readonly string[])[]> {
        return this.#current.conceals(table, rows);
    }

    /** Decide the same at every time. */
    async until(): Promise<number | undefined> {
        return undefined;
    }

    /** Decide by the next conditions. */
    async refresh(): Promise<void> {
        this.#current = this.#next;
    }

    /** Keep the access and the decisions on every change. */
    async invalidates(_changes: readonly Change[]): Promise<Invalidation> {
        return Invalidation.none;
    }
}

/** An audience seeing open notes until a moment and done notes once deciding after it. */
class TimedAudience implements Audience {
    /** List the tables whose changes decide visibility: none. */
    watches(): readonly Watch[] {
        return [];
    }
    /** The name of the audience. */
    readonly key = "timed";
    /** The clock telling the time. */
    readonly #clock: SimulatedClock;
    /** The moment the audience sees done notes from. */
    readonly #moment: number;
    /** The conditions deciding before the moment. */
    readonly #before = new ConditionAudience(new Map([[note, { title: "Open" }]]));
    /** The conditions deciding from the moment on. */
    readonly #after = new ConditionAudience(new Map([[note, { title: "Done" }]]));
    /** The conditions decided last. */
    #current: ConditionAudience;

    /** Decide by a clock with a moment the decisions change at. */
    constructor(clock: SimulatedClock, moment: number) {
        this.#clock = clock;
        this.#moment = moment;
        this.#current = this.#decided();
    }

    /** Match the candidates of a table's visible rows as of now. */
    candidates(table: Table, extent: "some" | "all") {
        return this.#current.candidates(table, extent);
    }

    /** Match exactly the visible rows of a table as of now. */
    readable(table: Table) {
        return this.#current.readable(table);
    }

    /** Show the rows visible now. */
    visible(table: Table, rows: readonly Row[]) {
        return this.#current.visible(table, rows);
    }

    /** List no concealed columns. */
    concealable(): readonly string[] {
        return [];
    }

    /** List no guards, as nothing is concealed. */
    guards(): readonly string[] {
        return [];
    }

    /** Conceal nothing. */
    async conceals(_table: Table, rows: readonly Row[]): Promise<readonly (readonly string[])[]> {
        return rows.map(() => []);
    }

    /** Read the moment the decisions change, absent once decided after it. */
    async until(): Promise<number | undefined> {
        return this.#current === this.#before ? this.#moment : undefined;
    }

    /** Decide as of now. */
    async refresh(): Promise<void> {
        this.#current = this.#decided();
    }

    /** Keep the access and the decisions on every change. */
    async invalidates(_changes: readonly Change[]): Promise<Invalidation> {
        return Invalidation.none;
    }

    /** Read the conditions deciding as of now. */
    #decided(): ConditionAudience {
        return this.#clock.now() < this.#moment ? this.#before : this.#after;
    }
}

/** An audience showing every note, deciding again on each project change. */
class ProjectAudience extends ConditionAudience {
    /** List the project changes, which decide visibility. */
    override watches(): readonly Watch[] {
        return [Watch.of(project, ["inbox"])];
    }

    /** Decide every row again on a project change. */
    override async invalidates(changes: readonly Change[]): Promise<Invalidation> {
        return { ...Invalidation.none, all: changes.filter((change) => change.table === project) };
    }
}

/** An audience deciding by conditions in memory, recording what it is asked. */
class RecordingAudience extends ConditionAudience {
    /** The permission and the titles of the rows of each decision. */
    readonly decisions: unknown[][] = [];

    /** Record the permission and the rows, and decide them by the conditions. */
    override async visible(
        table: Table,
        rows: readonly Row[],
        _position?: LogPosition,
        permission?: string,
    ): Promise<ReadonlySet<number>> {
        this.decisions.push([permission, ...rows.map((row) => row["title"])]);

        return await super.visible(table, rows);
    }
}

test("decide a changed row once for each permission", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, title: "Open" }),
    );

    // collect the note through three queries, one of them under a permission of its own
    const audience = new RecordingAudience(new Map(), new Map(), { isInMemory: true });
    const window = { table: note, scopes: ["inbox"], limit: 5 };
    const evaluation = new Evaluation(
        feed,
        {
            byId: { ...window, orderBy: { id: "asc" } },
            byTitle: { ...window, orderBy: { title: "asc" } },
            editable: { ...window, orderBy: { title: "asc" }, permission: "edit" },
        },
        audience,
    );
    const position = await database.log.position();
    await evaluation.collect(position);
    audience.decisions.length = 0;

    // retitle the note
    await database.transaction(async (transaction) => {
        await transaction.update(note).set({ title: "Done" }).where(eq(note.id, first.id));
    });
    const pages = await Array.fromAsync(
        await evaluation.advance(position, true, new AbortController().signal),
    );

    // decide the note once for two queries, and again under the other permission
    expect(audience.decisions).toEqual([
        [undefined, "Done"],
        ["edit", "Done"],
    ]);
    expect(pages.flatMap((page) => page.changes.map(({ row }) => row["title"]))).toEqual(["Done"]);
});

test("redecide on access changes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note, project]);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, title: "Open" }),
    );

    // collect the note under an audience deciding again on project changes
    const evaluation = new Evaluation(
        feed,
        { notes: { table: note, scopes: ["inbox"] } },
        new ProjectAudience(new Map()),
    );
    const position = await database.log.position();
    await evaluation.collect(position);

    // change access and retitle the note in one transaction
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p", scope: "inbox", name: "Launch" });
        await transaction.update(note).set({ title: "Done" }).where(eq(note.id, "a"));
    });
    const pages = [];
    for await (const page of await evaluation.advance(
        position,
        true,
        new AbortController().signal,
    )) {
        pages.push(page);
    }

    // send the retitled note with the decisions made again
    expect(
        pages.flatMap((page) =>
            page.changes.map((change) => [change.operation, change.row["id"], change.row["title"]]),
        ),
    ).toEqual([["update", "a", "Done"]]);
});

test("send rows after redecision", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Open" },
                { ...first, id: "b", title: "Done" },
            ]),
    );

    // collect the open note through the feed's shared reads
    const audience = new SwitchingAudience(
        new ConditionAudience(new Map([[note, { title: "Open" }]])),
        new ConditionAudience(new Map([[note, { title: "Done" }]])),
    );
    const evaluation = new Evaluation(
        feed,
        {
            notes: { table: note, scopes: ["inbox"] },
            byTitle: { table: note, scopes: ["inbox"], orderBy: { title: "asc" }, limit: 5 },
        },
        audience,
    );
    const position = await database.log.position();
    await evaluation.collect(position);

    // swap the open note for the done note once the audience decides again
    const page = await evaluation.redecide(position, position, true, []);
    expect(page.changes.map((change) => [change.operation, change.row["id"]])).toEqual([
        ["insert", "b"],
        ["delete", "a"],
    ]);
});

/** Show every open note, hiding the subtitle of one. */
function hiding(id: string): ConditionAudience {
    return new ConditionAudience(
        new Map([[note, { title: "Open" }]]),
        new Map([[note, { when: { id }, columns: ["subtitle"] }]]),
    );
}

/** Read each change's operation, note and subtitle as the subscriber sees them. */
function imagesOf(changes: readonly RowChange[]) {
    return changes.map((change) => [
        change.operation,
        change.row["id"],
        change.row["subtitle"] ?? null,
    ]);
}

/** Build the queries of a replica of some tasks with their comments. */
function followTasks(...followed: readonly string[]) {
    return new Replica({
        name: "tasks",
        scope: "a",
        tables: [task],
        where: new Map([[task, followed.map((id) => ({ id }))]]),
        includes: new Map([[task, { comments: true }]]),
        relations,
        isRelayed: false,
    }).queries;
}

test("read only added conditions", async () => {
    // evaluate a replica of three tasks with their comments
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [task, comment] });
    const row = { scope: "a", projectId: null, points: null, title: null, isSecret: false };
    const ids = ["t1", "t2", "t3", "t4"];
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(task)
                .values(ids.map((id, rank) => ({ ...row, id, state: "open" as const, rank }))),
    );
    const evaluation = new Evaluation(
        new Feed(database, [task, comment]),
        followTasks("t1", "t2", "t3"),
        EVERYONE,
    );
    const hydrated = await evaluation.hydrate(await database.log.position());
    while ((await hydrated.next()).done !== true) {
        // read every page
    }

    // drop the first task, then add another before the rest
    const reshapes: unknown[] = [];
    for (const followed of [
        ["t2", "t3"],
        ["t4", "t2", "t3"],
    ]) {
        const spans = simulation.telemetry.spans.length;
        const { changes } = await evaluation.reshape(followTasks(...followed));
        reshapes.push({
            read: simulation.telemetry.spans
                .slice(spans)
                .filter((span) => span.name === "destack.dataflow.hydrate").length,
            changes: changes.map((change) => [change.operation, change.row["id"]]),
        });
    }

    expect(reshapes).toEqual([
        { read: 0, changes: [["delete", "t1"]] },
        { read: 1, changes: [["insert", "t4"]] },
    ]);
});

test("send changed images only", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Open", subtitle: "one" },
                { ...first, id: "b", title: "Open", subtitle: "two" },
                { ...first, id: "c", title: "Open", subtitle: "three" },
            ]),
    );

    // show every note, hiding the subtitle of b, then of c once the audience decides again
    const evaluation = new Evaluation(
        feed,
        { notes: { table: note, scopes: ["inbox"] } },
        new SwitchingAudience(hiding("b"), hiding("c")),
    );
    const position = await database.log.position();
    const hydrated = await evaluation.hydrate(position);
    const sent: Page[] = [];
    for (let step = await hydrated.next(); ; step = await hydrated.next()) {
        sent.push(step.value);
        if (step.done === true) {
            break;
        }
    }

    // send b shown and c hidden, and nothing of a, whose image stays the same
    const page = await evaluation.redecide(position, position, true, []);
    expect({
        sent: imagesOf(sent.flatMap((each) => each.changes)),
        redecided: imagesOf(page.changes),
    }).toEqual({
        sent: [
            ["insert", "a", "one"],
            ["insert", "b", null],
            ["insert", "c", "three"],
        ],
        redecided: [
            ["update", "b", "two"],
            ["update", "c", null],
        ],
    });
});

test("reread expired windows", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Open" },
                { ...first, id: "b", title: "Done" },
            ]),
    );

    // collect the open note through the feed's shared reads before the moment
    const evaluation = new Evaluation(
        feed,
        { notes: { table: note, scopes: ["inbox"] } },
        new TimedAudience(clock, 2000),
    );
    const position = await database.log.position();
    await evaluation.collect(position);

    // swap the open note for the done note once the moment passed
    await simulation.jump(2000);
    const page = await evaluation.redecide(position, position, true, []);
    expect(page.changes.map((change) => [change.operation, change.row["id"]])).toEqual([
        ["insert", "b"],
        ["delete", "a"],
    ]);
});

test("wake streams at expiry", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const evaluation = new Evaluation(
        feed,
        { notes: { table: note, scopes: ["inbox"] } },
        new TimedAudience(clock, 2000),
    );
    const { sequence } = await database.log.position();

    // wait from two streams, the first stopping halfway to the expiry
    const woken: string[] = [];
    const stopping = new AbortController();
    const waits = [
        evaluation
            .wait(sequence, stopping.signal, [])
            .then(() => woken.push(`first ${clock.now()}`)),
        evaluation
            .wait(sequence, new AbortController().signal, [])
            .then(() => woken.push(`second ${clock.now()}`)),
    ];
    void clock.sleep(500).then(() => stopping.abort());
    await simulation.wait(Promise.all(waits));

    // wake the second stream at the expiry the first one no longer waits for
    expect(woken).toEqual(["first 1500", "second 2000"]);
});

test("yield between pages in collect and reshape while commits arrive", async () => {
    // store four notes with pageSize 2 so collect and reshape span multiple pages
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const ids = ["n1", "n2", "n3", "n4"];
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values(
            ids.map((id) => ({
                ...first,
                id,
                title: `Title ${id}`,
            })),
        );
    });

    // intercept scheduler yields to commit an insert, an update, and a delete between two pages
    let yields = 0;
    let isCommitted = false;
    const feed = new Feed(database, [note], { pageSize: 2 });
    const baseYield = feed.scheduler.yield.bind(feed.scheduler);
    const evaluation = new Evaluation(
        feed,
        { initial: { table: note, scopes: ["inbox"], where: { id: "n1" } } },
        EVERYONE,
    );
    const start = await database.log.position();
    const hydrated = await evaluation.hydrate(start);
    while ((await hydrated.next()).done !== true) {
        // hydrate initial query
    }

    // reshape to all notes, triggering the concurrent insert, update, and delete mid-reshape
    Object.assign(feed.scheduler, {
        yield: async () => {
            yields += 1;
            if (!isCommitted) {
                isCommitted = true;
                await database.transaction(async (transaction) => {
                    await transaction
                        .insert(note)
                        .values({ ...first, id: "n5", title: "Title n5" });
                    await transaction
                        .update(note)
                        .set({ title: "Updated n1" })
                        .where(eq(note.id, "n1"));
                    await transaction.delete(note).where(eq(note.id, "n2"));
                });
            }
            await baseYield();
        },
    });
    const reshaped = await evaluation.reshape({
        all: { table: note, scopes: ["inbox"] },
    });
    const live = new Map<string, string>();
    live.set("n1", "Title n1");
    const apply = (changes: readonly RowChange[]) => {
        for (const change of changes) {
            const id = typeof change.row["id"] === "string" ? change.row["id"] : "";
            const title = typeof change.row["title"] === "string" ? change.row["title"] : "";
            if (change.operation === "delete") {
                live.delete(id);
            } else {
                live.set(id, title);
            }
        }
    };
    apply(reshaped.changes);

    // advance past the concurrent commit and verify insert, update, and delete all arrive
    const afterCommit = await database.log.position();
    const advanced = await evaluation.advance(start, true, new AbortController().signal);
    for await (const page of advanced) {
        apply(page.changes);
    }

    // also verify collect yields between pages
    const yieldsBeforeCollect = yields;
    await evaluation.collect(afterCommit);

    expect({
        yieldedInReshape: yieldsBeforeCollect > 0,
        yieldedInCollect: yields > yieldsBeforeCollect,
        rows: [...live.entries()].toSorted(([left], [right]) => left.localeCompare(right)),
    }).toEqual({
        yieldedInReshape: true,
        yieldedInCollect: true,
        rows: [
            ["n1", "Updated n1"],
            ["n3", "Title n3"],
            ["n4", "Title n4"],
            ["n5", "Title n5"],
        ],
    });
});

/** Sort a collected row map deterministically by key. */
function sortedEntries(view: Map<string, string>): [string, string][] {
    return [...view.entries()].toSorted(([left], [right]) => left.localeCompare(right));
}

/** Apply row changes into a map keyed by table and row id. */
function applyRows(view: Map<string, string>, changes: readonly RowChange[]): void {
    for (const change of changes) {
        const id = typeof change.row["id"] === "string" ? change.row["id"] : "";
        const key = `${change.table}:${id}`;
        if (change.operation === "delete") {
            view.delete(key);
        } else {
            view.set(key, JSON.stringify(change.row));
        }
    }
}

test("decide only affected queries again", async () => {
    for (const seed of [1, 7, 19]) {
        // open a database whose audience invalidates single tables
        const simulation = testSimulation({ seed, start: START });
        const database = await open({ simulation, tables: Workload.tables });
        const feed = new Feed(database, Workload.tables);
        const random = new Random(seed);
        const workload = new Workload(random, { projects: 2, tasks: 4, comments: 6 });
        let isShowingProjects = true;
        let isShowingTasks = true;
        let invalidatedTables: Table[] = [];
        const audience: Audience = {
            ...EVERYONE,
            async invalidates() {
                const tables = [...invalidatedTables];

                return {
                    access: [],
                    all: [],
                    rows: async () => new Map(tables.map((table) => [table, {}])),
                };
            },
            async visible(table, rows) {
                if (
                    (table === project && !isShowingProjects) ||
                    (table === task && !isShowingTasks)
                ) {
                    return new Set<number>();
                }

                return new Set(rows.keys());
            },
        };
        const queries = {
            projects: { table: project, scopes: ["inbox"] },
            ...followTasks("t0", "t1", "t2"),
        };
        const split = new Evaluation(feed, queries, audience);
        const full = new Evaluation(feed, queries, audience);

        // seed initial rows and hydrate both evaluations at the same position
        await workload.seed(database, 4);
        const startPosition = await database.log.position();
        const hydrateAll = async (evaluation: Evaluation) => {
            const view = new Map<string, string>();
            const pages = await evaluation.hydrate(startPosition);
            for (let step = await pages.next(); ; step = await pages.next()) {
                applyRows(view, step.value.changes);
                if (step.done === true) {
                    break;
                }
            }

            return view;
        };
        const splitView = await hydrateAll(split);
        const fullView = await hydrateAll(full);

        // compare both after each write
        let cursor = startPosition;
        let projectOnlySteps = 0;
        let skippedIncludeHydrates = 0;
        for (let step = 0; step < 25; step += 1) {
            await workload.write(database);
            const after = await database.log.position();
            const read = await feed.changes(full.watches(), cursor.sequence);
            if (read === undefined || read.changes.length === 0) {
                cursor = after;
                continue;
            }
            if (random.chance(0.4)) {
                if (random.chance(0.5)) {
                    isShowingProjects = !isShowingProjects;
                }
                invalidatedTables = [project];
                projectOnlySteps += 1;
            } else if (random.chance(0.5)) {
                if (random.chance(0.5)) {
                    isShowingTasks = !isShowingTasks;
                }
                invalidatedTables = random.chance(0.5) ? [task] : [task, comment];
            } else {
                invalidatedTables = [];
            }

            // advance one, and decide every row of the other again
            const spanBefore = simulation.telemetry.spans.length;
            const pages = await split.advance(cursor, true, new AbortController().signal);
            for await (const current of pages) {
                applyRows(splitView, current.changes);
            }
            if (invalidatedTables.length === 1 && invalidatedTables[0] === project) {
                const hydrates = simulation.telemetry.spans
                    .slice(spanBefore)
                    .filter((span) => span.name === "destack.dataflow.hydrate").length;
                if (hydrates === 1) {
                    skippedIncludeHydrates += 1;
                }
            }
            const fullPage = await full.redecide(cursor, after, true, read.changes);
            applyRows(fullView, fullPage.changes);
            cursor = after;

            expect(sortedEntries(splitView)).toEqual(sortedEntries(fullView));
        }

        expect(projectOnlySteps).toBeGreaterThan(0);
        expect(skippedIncludeHydrates).toBe(projectOnlySteps);
    }
});

test("yield between queries", async () => {
    // follow four small queries
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, title: "Open" }),
    );
    const query = { table: note, scopes: ["inbox"] };
    const evaluation = new Evaluation(
        feed,
        { first: query, second: query, third: query, fourth: query },
        new ConditionAudience(new Map()),
    );

    // count the yields
    const spy = vi.spyOn(feed.scheduler, "yield");
    await Array.fromAsync(await evaluation.hydrate(await database.log.position()));

    expect(spy).toHaveBeenCalledTimes(4);
});

test("measure a group once", async () => {
    // store a project with two tasks
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Inbox" });
        await transaction.insert(task).values(
            ["First", "Second"].map((title, rank) => ({
                id: `t${rank}`,
                scope: "inbox",
                projectId: "p1",
                title,
                state: "open" as const,
                rank,
                isSecret: false,
            })),
        );
    });

    // count the project's tasks in three queries
    const audience = new RecordingAudience(new Map(), new Map(), { isInMemory: true });
    const readable = vi.spyOn(audience, "readable");
    const base = {
        table: project,
        scopes: ["inbox"],
        relations,
        extras: { tasks: Expression.rollup("count", "tasks") },
    };
    const evaluation = new Evaluation(
        feed,
        {
            first: { ...base, orderBy: { id: "asc" } },
            second: { ...base, orderBy: { name: "asc" } },
            third: { ...base, where: { name: "Inbox" } },
        },
        audience,
    );
    const patch = await evaluation.collect(await database.log.position());

    // decide the tasks once
    const tasks = audience.decisions.filter((titles) => titles.includes("First"));
    expect({
        tasks,
        readable: readable.mock.calls.length,
        rows: [...patch.rows.values()].map(({ row }) => row["name"]),
    }).toEqual({ tasks: [[undefined, "First", "Second"]], readable: 1, rows: ["Inbox"] });
});

test("collect only changed queries", async () => {
    // insert a note and a project
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note, project]);
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values({ ...first, title: "Open" });
        await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Alpha" });
    });

    // hydrate the project query alone
    const evaluation = new Evaluation(
        feed,
        {
            notes: { table: note, scopes: ["inbox"] },
            projects: { table: project, scopes: ["inbox"] },
        },
        EVERYONE,
    );
    const position = await database.log.position();
    const initial = await evaluation.hydrate(position, ["projects"]);
    await Array.fromAsync(initial);

    // change the project
    await database.transaction(async (transaction) => {
        await transaction.update(project).set({ name: "Beta" }).where(eq(project.id, "p1"));
    });
    const spansBefore = simulation.telemetry.spans.length;
    const pages = await Array.fromAsync(
        await evaluation.advance(position, true, new AbortController().signal),
    );
    const hydrates = simulation.telemetry.spans
        .slice(spansBefore)
        .filter((span) => span.name === "destack.dataflow.hydrate");

    expect({
        hydrates,
        names: pages.flatMap((page) => page.changes.map(({ row }) => row["name"])),
    }).toEqual({ hydrates: [], names: ["Beta"] });
});

test("wake a Now stream query when a row comes due and resume without hydrating", async () => {
    // insert a future task and an unrelated note
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note, task]);
    const dueAt = START + 60_000;
    await database.transaction(async (transaction) => {
        await transaction.insert(note).values({ ...first, title: "Static" });
        await transaction.insert(task).values({
            id: "t1",
            scope: "inbox",
            projectId: null,
            title: "Wake me",
            state: "open",
            rank: dueAt,
            isSecret: false,
        });
    });

    // open a stream with an unbound Now query
    const queries = {
        notes: { table: note, scopes: ["inbox"] },
        due: { table: task, scopes: ["inbox"], where: { rank: { lte: now } } },
    };
    const controller = new AbortController();
    const iterator = feed.subscribe(queries, undefined, controller.signal, {
        audience: EVERYONE,
    });

    // read the initial snapshot without the future task
    const initial = await iterator.next();
    expect(initial.done).toBe(false);
    if (initial.done === true) {
        throw new Error("expected initial page");
    }
    expect(initial.value.changes.map(({ row }) => row["title"])).toEqual(["Static"]);
    const afterInitial = initial.value.position;

    // advance the clock to dueAt
    const waking = iterator.next();
    await simulation.jump(dueAt);
    const woke = await waking;
    expect(woke.done).toBe(false);
    if (woke.done === true) {
        throw new Error("expected waking page");
    }
    expect(woke.value.changes.map(({ row }) => row["title"])).toEqual(["Wake me"]);
    const afterWake = woke.value.position;
    controller.abort();

    // reopen at a later instant without hydrating
    await simulation.jump(dueAt + 600_000);
    const logsBefore = simulation.telemetry.logs.length;
    const spansBefore = simulation.telemetry.spans.length;
    const resumed = await Array.fromAsync(
        feed.subscribe(queries, afterWake, new AbortController().signal, {
            audience: EVERYONE,
            previous: queries,
            drain: AbortSignal.abort(),
        }),
    );

    const opened = simulation.telemetry.logs
        .slice(logsBefore)
        .find((record) => record.attributes["destack.stream.opening"] !== undefined);
    const hydrates = simulation.telemetry.spans
        .slice(spansBefore)
        .filter((span) => span.name === "destack.dataflow.hydrate");
    expect(resumed.length).toBeGreaterThanOrEqual(1);
    expect(afterInitial.sequence).toBe(afterWake.sequence);
    expect(opened?.attributes["destack.stream.opening"]).toBe("resume");
    expect(opened?.attributes["destack.stream.hydrated"]).toBe(0);
    expect(hydrates.length).toBe(0);
});

test("wake a relation include, a limited page, and two due times jumped at once", async () => {
    // insert a project and tasks with future due times
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const firstDue = START + 60_000;
    const secondDue = START + 120_000;
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Inbox" });
        await transaction.insert(task).values([
            {
                id: "t-beta",
                scope: "inbox",
                projectId: "p1",
                title: "Beta",
                state: "open",
                rank: START,
                isSecret: false,
            },
            {
                id: "t-alpha",
                scope: "inbox",
                projectId: "p1",
                title: "Alpha",
                state: "open",
                rank: firstDue,
                isSecret: false,
            },
            {
                id: "t-gamma",
                scope: "inbox",
                projectId: "p1",
                title: "Gamma",
                state: "open",
                rank: secondDue,
                isSecret: false,
            },
        ]);
    });

    // follow a relation include and limited query
    const queries = {
        projects: {
            table: project,
            scopes: ["inbox"],
            relations,
            with: {
                tasks: {
                    where: { rank: { lte: now } },
                    orderBy: { title: "asc" as const },
                },
            },
        },
        top: {
            table: task,
            scopes: ["inbox"],
            where: { rank: { lte: now } },
            orderBy: { title: "asc" as const },
            limit: 1,
        },
    };
    const controller = new AbortController();
    const iterator = feed.subscribe(queries, undefined, controller.signal, {
        audience: EVERYONE,
    });

    // initially only Beta is due
    const initial = await iterator.next();
    expect(initial.done).toBe(false);
    if (initial.done === true) {
        throw new Error("expected initial page");
    }
    const initialTasks = initial.value.changes
        .filter(({ row }) => row["title"] !== undefined)
        .map(({ row }) => row["title"]);
    expect(initialTasks).toEqual(["Beta"]);

    // jump past both due times at once
    const waking = iterator.next();
    await simulation.jump(secondDue + 60_000);
    const woke = await waking;
    controller.abort();
    expect(woke.done).toBe(false);
    if (woke.done === true) {
        throw new Error("expected waking page");
    }
    const entered = woke.value.changes
        .filter(({ operation, row }) => operation === "insert" && typeof row["title"] === "string")
        .map(({ row }) => (typeof row["title"] === "string" ? row["title"] : ""))
        .toSorted((left, right) => left.localeCompare(right));
    expect(entered).toEqual(["Alpha", "Gamma"]);

    // verify a limited query swaps Beta for Alpha
    const limitedController = new AbortController();
    const limitedSim = testSimulation({ seed: 2, start: START });
    const limitedDb = await open({ simulation: limitedSim });
    const limitedFeed = new Feed(limitedDb, [task]);
    await limitedDb.transaction(async (transaction) => {
        await transaction.insert(task).values([
            {
                id: "t-beta",
                scope: "inbox",
                projectId: null,
                title: "Beta",
                state: "open",
                rank: START,
                isSecret: false,
            },
            {
                id: "t-alpha",
                scope: "inbox",
                projectId: null,
                title: "Alpha",
                state: "open",
                rank: firstDue,
                isSecret: false,
            },
        ]);
    });
    const limitedIter = limitedFeed.subscribe(
        {
            top: {
                table: task,
                scopes: ["inbox"],
                where: { rank: { lte: now } },
                orderBy: { title: "asc" as const },
                limit: 1,
            },
        },
        undefined,
        limitedController.signal,
        { audience: EVERYONE },
    );
    const firstPage = await limitedIter.next();
    expect(firstPage.done).toBe(false);
    const nextLimited = limitedIter.next();
    await limitedSim.jump(firstDue);
    const wokeLimited = await nextLimited;
    limitedController.abort();
    expect(wokeLimited.done).toBe(false);
    if (wokeLimited.done === true) {
        throw new Error("expected limited wake page");
    }
    expect(wokeLimited.value.changes.map(({ operation, row }) => [operation, row["id"]])).toEqual([
        ["delete", "t-beta"],
        ["insert", "t-alpha"],
    ]);
});

test("wake after reshaping a Now query under the same name", async () => {
    // insert a future open task and an earlier closed task
    const origin = 1_700_000_000_000;
    const closedDue = origin + 60_000;
    const openDue = origin + 120_000;
    const simulation = testSimulation({ seed: 3, start: origin });
    const database = await open({ simulation });
    const feed = new Feed(database, [task]);
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values([
            {
                id: "t-closed",
                scope: "inbox",
                projectId: null,
                title: "Closed",
                state: "done",
                rank: closedDue,
                isSecret: false,
            },
            {
                id: "t-open",
                scope: "inbox",
                projectId: null,
                title: "Open",
                state: "open",
                rank: openDue,
                isSecret: false,
            },
        ]);
    });

    // reshape the same query name with another condition
    const evaluation = new Evaluation(
        feed,
        {
            due: {
                table: task,
                scopes: ["inbox"],
                where: { rank: { lte: now } },
            },
        },
        EVERYONE,
    );
    const position = await database.log.position();
    await evaluation.collect(position);
    const reshaped = await evaluation.reshape({
        due: {
            table: task,
            scopes: ["inbox"],
            where: { state: "open", rank: { lte: now } },
        },
    });
    expect(reshaped.changes).toEqual([]);

    // jump past closedDue then openDue
    await simulation.jump(closedDue);
    const before = await evaluation.next(0, position);
    expect(before?.pages.flatMap((page) => page.changes)).toEqual([]);
    expect(before?.until).toBe(openDue);
    await simulation.jump(openDue);
    const woke = await evaluation.next(before?.index ?? 0, position);
    expect(
        woke?.pages
            .flatMap((page) => page.changes)
            .map(({ operation, row }) => [operation, row["id"]]),
    ).toEqual([["insert", "t-open"]]);
});

test("wake a live query comparing a time rollup to Now", async () => {
    // insert a project with a future task
    const simulation = testSimulation({ seed: 4, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const dueAt = START + 60_000;
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Inbox" });
        await transaction.insert(task).values({
            id: "t1",
            scope: "inbox",
            projectId: "p1",
            title: "Future",
            state: "open",
            rank: dueAt,
            isSecret: false,
        });
    });

    // subscribe to projects whose earliest task rank is due
    const controller = new AbortController();
    const iterator = feed.subscribe(
        {
            due: {
                table: project,
                scopes: ["inbox"],
                relations,
                extras: { earliest: Expression.rollup("min", "tasks", { column: "rank" }) },
                where: { earliest: { lte: now } },
            },
        },
        undefined,
        controller.signal,
        { audience: EVERYONE },
    );

    // read the empty initial snapshot
    const initial = await iterator.next();
    expect(initial.done).toBe(false);
    if (initial.done === true) {
        throw new Error("expected initial page");
    }
    expect(initial.value.changes).toEqual([]);

    // jump to dueAt and expect the project to enter
    const waking = iterator.next();
    await simulation.jump(dueAt);
    const woke = await waking;
    controller.abort();
    expect(woke.done).toBe(false);
    if (woke.done === true) {
        throw new Error("expected waking page");
    }
    expect(woke.value.changes.map(({ operation, row }) => [operation, row["id"]])).toEqual([
        ["insert", "p1"],
    ]);
});

test("deliver a row that came due between select and wait without another write", async () => {
    // insert a task due slightly after start
    const simulation = testSimulation({ seed: 5, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [task]);
    const dueAt = START + 500;
    await database.transaction(async (transaction) => {
        await transaction.insert(task).values({
            id: "t-gap",
            scope: "inbox",
            projectId: null,
            title: "Gap",
            state: "open",
            rank: dueAt,
            isSecret: false,
        });
    });

    // collect at START so the query binds at START, then move the clock past dueAt before waiting
    const evaluation = new Evaluation(
        feed,
        { due: { table: task, scopes: ["inbox"], where: { rank: { lte: now } } } },
        EVERYONE,
    );
    const position = await database.log.position();
    const initial = await evaluation.collect(position);
    expect(initial.rows.size).toBe(0);
    await simulation.jump(dueAt + 500);

    // wait returns immediately and next delivers the row without another write
    await evaluation.wait(position.sequence, new AbortController().signal, []);
    const woke = await evaluation.next(0, position);
    expect(
        woke?.pages
            .flatMap((page) => page.changes)
            .map(({ operation, row }) => [operation, row["id"]]),
    ).toEqual([["insert", "t-gap"]]);
});

test("fire a Deadline after a machine sleeps past its instant", async () => {
    // sleep eight hours during the third 60s wait slice
    let time = 0;
    const sleeps: number[] = [];
    const clock = {
        now: () => time,
        sleep: async (milliseconds: number) => {
            sleeps.push(milliseconds);
            time += sleeps.length === 3 ? 8 * 3_600_000 : milliseconds;
        },
    };
    const deadline = new Deadline(clock, 3_600_000);
    await new Promise<void>((resolve) => {
        if (deadline.signal.aborted) {
            resolve();
        } else {
            deadline.signal.addEventListener("abort", () => resolve(), { once: true });
        }
    });

    expect(sleeps).toEqual([60_000, 60_000, 60_000]);
    expect(deadline.signal.aborted).toBe(true);
});
