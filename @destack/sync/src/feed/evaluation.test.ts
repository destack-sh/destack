import { expect, test } from "@destack/test";
import { eq, type Row, type Table, type Change, type LogPosition } from "@destack/db";
import { first, note, open, project, START } from "../test/fixture.ts";
import { type Audience, Invalidation, Watch } from "./audience.ts";
import { Evaluation } from "./evaluation.ts";
import { Feed } from "./feed.ts";
import type { Page, RowChange } from "../query/page.ts";
import { ConditionAudience } from "./test/audience.ts";
import { SimulatedClock, type Simulation } from "@destack/environment/simulation";
import { testSimulation } from "@destack/test/world";

/** An audience deciding by some conditions, then by others once it decides again. */
class SwitchingAudience implements Audience {
    /** The tables whose changes decide visibility: none. */
    readonly watches: readonly Watch[] = [];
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
    candidates(table: Table) {
        return this.#current.candidates(table);
    }

    /** Report whether the candidates are exact under the current conditions. */
    isExact() {
        return this.#current.isExact();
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
    /** The tables whose changes decide visibility: none. */
    readonly watches = [];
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
    candidates(table: Table) {
        return this.#current.candidates(table);
    }

    /** Report whether the candidates are exact under the current conditions. */
    isExact() {
        return this.#current.isExact();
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
    /** The project changes, which decide visibility. */
    override readonly watches = [Watch.of(project, ["inbox"])];

    /** Decide every row again on a project change. */
    override async invalidates(changes: readonly Change[]): Promise<Invalidation> {
        return { ...Invalidation.none, all: changes.filter((change) => change.table === project) };
    }
}

/** An audience showing open notes, then done notes once a project change refreshes its access. */
class ProjectAccessAudience extends SwitchingAudience {
    /** The project changes, which decide visibility. */
    override readonly watches = [Watch.of(project, ["inbox"])];

    /** Refresh the access on a project change, invalidating the rows it decides by. */
    override async invalidates(changes: readonly Change[]): Promise<Invalidation> {
        const access = changes.filter((change) => change.table === project);
        const rows = access.length === 0 ? undefined : async () => new Map();

        return { access, all: [], rows };
    }
}

/** Advance an evaluation from a position to the log's end, reading each change it sends. */
async function advanced(evaluation: Evaluation, position: LogPosition) {
    const changes: RowChange[] = [];
    for await (const page of await evaluation.advance(
        position,
        true,
        new AbortController().signal,
    )) {
        changes.push(...page.changes);
    }

    return changes;
}

/** Read the tables that woke each deferred walk, in order. */
function wakes(simulation: Simulation) {
    return simulation.telemetry.logs
        .filter((record) => record.eventName === "destack.evaluation.woken")
        .map((record) => record.attributes["destack.evaluation.tables"]);
}

/** Show open notes, then done notes once a project change refreshes the access. */
function openThenDone(): ProjectAccessAudience {
    return new ProjectAccessAudience(
        new ConditionAudience(new Map([[note, { title: "Open" }]])),
        new ConditionAudience(new Map([[note, { title: "Done" }]])),
    );
}

/** The first two notes by title, a query deciding rows together. */
const FIRST_NOTES = {
    notes: { table: note, scopes: ["inbox"], orderBy: { title: "asc" as const }, limit: 2 },
};

test("walk deferred rows once a change reads them", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note, project]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "b", title: "B" },
                { ...first, id: "c", title: "C" },
            ]),
    );

    // resume one evaluation and collect another at the same position
    const position = await database.log.position();
    const resumed = new Evaluation(feed, FIRST_NOTES, new ConditionAudience(new Map()));
    resumed.defer(position);
    const fresh = new Evaluation(feed, FIRST_NOTES, new ConditionAudience(new Map()));
    await fresh.collect(position);

    // change a table no query reads, then a note that pushes another out
    await database.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p", scope: "inbox", name: "Launch" }),
    );
    const unread = await advanced(resumed, position);
    const unreadWakes = wakes(simulation);
    const middle = await database.log.position();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "a", title: "A" }),
    );

    // walk once the note changes, then send exactly what the collected evaluation sends
    const sent = await advanced(resumed, middle);
    expect({
        unread,
        unreadWakes,
        wakes: wakes(simulation),
        sent: sent.map((change) => [change.operation, change.row["id"]]),
        changes: sent,
    }).toEqual({
        unread: [],
        unreadWakes: [],
        wakes: [["destack__sync__note"]],
        sent: [
            ["insert", "a"],
            ["delete", "c"],
        ],
        changes: await advanced(fresh, position),
    });
});

test("walk deferred rows before an access change", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note, project]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Open" },
                { ...first, id: "b", title: "Done" },
            ]),
    );

    // resume one evaluation and collect another at the same position
    const position = await database.log.position();
    const resumed = new Evaluation(feed, FIRST_NOTES, openThenDone());
    resumed.defer(position);
    const fresh = new Evaluation(feed, FIRST_NOTES, openThenDone());
    await fresh.collect(position);

    // change the access alone, no query's table
    await database.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p", scope: "inbox", name: "Launch" }),
    );

    // walk under the old access, then swap the open note for the done one like the collected evaluation
    const sent = await advanced(resumed, position);
    expect({
        wakes: wakes(simulation),
        sent: sent.map((change) => [change.operation, change.row["id"]]),
        changes: sent,
    }).toEqual({
        wakes: [["destack__sync__project"]],
        sent: [
            ["insert", "b"],
            ["delete", "a"],
        ],
        changes: await advanced(fresh, position),
    });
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
        { notes: { table: note, scopes: ["inbox"] } },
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
    const walked = await evaluation.walk(position, "snapshot");
    const sent: Page[] = [];
    for (let step = await walked.next(); ; step = await walked.next()) {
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
