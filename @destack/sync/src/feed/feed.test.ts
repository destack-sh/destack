import { expect, onTestFinished, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TestDatabase } from "@destack/db/test";
import { type JsonObject, nth, present, schema } from "@destack/schema";
import { DatabaseError, defineRelations, defineTable, eq, json, TABLE, text } from "@destack/db";
import { Feed } from "./feed.ts";
import { EVERYONE, Invalidation, type Audience } from "./audience.ts";
import { Subscription } from "../replica/publication.ts";
import { replicaTables } from "../replica/table.ts";
import type { Stream } from "./stream.ts";
import type { Page } from "../query/page.ts";
import {
    defineNote,
    first,
    nextValue,
    note,
    open,
    project,
    relations,
    take,
    task,
    until,
    START,
} from "../test/fixture.ts";
import { Follower } from "./test/replica.ts";
import {
    AUDIENCE,
    FILTERS,
    WINDOWS,
    CHAINS,
    COMPUTED,
    LOOKUPS,
    RELATED,
    ROLLUPS,
    EVERYTHING,
    WITHIN,
    TREE,
    GUARDED,
    GUARDED_AUDIENCE,
    GUARDED_MEMORY_AUDIENCE,
    MEMORY_AUDIENCE,
    PATHS,
    TALLIES,
} from "./test/query.ts";
import { Random } from "./test/random.ts";
import { Workload } from "./test/workload.ts";
import type { Item, Query } from "../query/query.ts";
import { testSimulation } from "@destack/test/world";
import { followRuns, readOnce, seededRuns, followAtScale } from "./test/run.ts";

/** The commits the stress test writes. */
const STRESS_COMMITS = 100;

/** The watches of different queries, more than the dataflows a feed shares unwatched. */
const WATCHES = 100;

/** The streams the stress test follows one query with. */
const STRESS_STREAMS = 50;

test("repeat positions at heartbeats", async () => {
    // follow the notes of a scope to their snapshot on a stopped clock
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { heartbeat: 60_000 });
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal);
    let snapshot = await nextValue(pages);
    while (!snapshot.complete) {
        snapshot = await nextValue(pages);
    }

    // advance the clock past one heartbeat, and read the repeated position as the next page
    const repeated = nextValue(pages);
    await simulation.jump(clock.now() + 60_000);
    expect(await repeated).toEqual({
        reset: false,
        complete: true,
        changes: [],
        position: snapshot.position,
    });
    await pages.return(undefined);
});

test("report drained streams closed", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow the inbox's notes, draining the stream before it starts
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const drain = new AbortController();
    drain.abort();
    const streams: [string, Stream][] = [];
    const pages = feed.subscribe(
        { notes: { table: note, scopes: ["inbox"] } },
        undefined,
        AbortSignal.timeout(5000),
        {
            drain: drain.signal,
            opened: (stream) => streams.push(["opened", stream]),
            closed: (stream) => streams.push(["closed", stream]),
        },
    );

    // read the stream to its end, which its first completed page arrives at
    const read: Page[] = [];
    for await (const page of pages) {
        read.push(page);
    }
    expect([
        read.at(-1)?.complete,
        streams.map(([event]) => event),
        streams[0]?.[1] === streams[1]?.[1],
    ]).toEqual([true, ["opened", "closed"], true]);
});

test("hold outside commits until heartbeat", async () => {
    // follow the inbox's notes to their snapshot
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { heartbeat: 60_000 });
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal);
    let snapshot = await nextValue(pages);
    while (!snapshot.complete) {
        snapshot = await nextValue(pages);
    }

    // commit an archived note, and see the stream publish nothing once the feed read it
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "archived", scope: "archive" }),
    );
    const next = nextValue(pages);
    let isSettled = false;
    void next.then(() => {
        isSettled = true;
    });
    await simulation.idle();
    const isQuiet = !isSettled;

    // commit another, and read the current position at the next heartbeat
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "later", scope: "archive" }),
    );
    const later = await database.log.position();
    const beat = await simulation.wait(next);
    expect({ isQuiet, beat, at: clock.now() - 1000 }).toEqual({
        isQuiet: true,
        beat: { reset: false, complete: true, changes: [], position: later },
        at: 60_000,
    });
    await pages.return(undefined);
});

test("publish positions to waiters", async () => {
    // follow the inbox's notes to their snapshot, under a follower's request
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { heartbeat: 60_000 });
    const caller = "follower";
    const subscription = {
        name: "notes",
        publication: "notes",
        scope: "inbox",
        target: "inbox",
        parameters: { title: "Open" },
        revision: await database.log.position(),
    };
    await Subscription.request(database, subscription, caller);
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe(await notesQueries({ title: "Open" }), undefined, signal, {
        request: {
            feed,
            key: { name: "notes", scope: "inbox", target: "inbox", caller },
            parameters: { title: "Open" },
            queries: notesQueries,
        },
    });
    let snapshot = await nextValue(pages);
    while (!snapshot.complete) {
        snapshot = await nextValue(pages);
    }

    // commit an archived note, and see the stream publish nothing once the feed read it
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "archived", scope: "archive" }),
    );
    const archived = await database.log.position();
    const next = nextValue(pages);
    let isSettled = false;
    void next.then(() => {
        isSettled = true;
    });
    await simulation.idle();
    const isQuiet = !isSettled;

    // wait for the archived note's position, and read the source's position before any heartbeat
    await Subscription.request(database, { ...subscription, waiting: archived }, caller);
    const page = await simulation.wait(next);
    const { log, epoch } = archived;
    expect({
        isQuiet,
        page: { ...page, position: { ...page.position, sequence: undefined } },
        isReached: page.position.sequence >= archived.sequence,
        at: clock.now() - 1000,
    }).toEqual({
        isQuiet: true,
        page: {
            reset: false,
            complete: true,
            changes: [],
            position: { log, epoch, sequence: undefined },
        },
        isReached: true,
        at: 0,
    });
    await pages.return(undefined);
});

test("maintain a scope query", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"], where: { title: "Open" } };
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Open" },
                { ...first, id: "b", title: "Done" },
                { ...first, id: "c", title: "Open", scope: "archive" },
            ]),
    );

    // snapshot the matching rows of the scope
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe({ notes: query }, undefined, signal);
    const snapshot = nth(await take(pages, (page) => page.complete), 0);
    expect(snapshot).toEqual({
        reset: true,
        complete: true,
        changes: [
            {
                table: note[TABLE].sqlName,
                operation: "insert",
                row: {
                    id: "a",
                    title: "Open",
                    scope: "inbox",
                    subtitle: null,
                    views: "9007199254740993",
                    labels: ["draft"],
                    editedAt: 1790244000123,
                    attachment: "AQID",
                },
            },
        ],
        position: await database.log.position(),
    });

    // enter, leave and move between scopes
    const following = feed.subscribe({ notes: query }, snapshot.position, signal);
    const next = take(following, (page) => page.changes.some((change) => change.row["id"] === "c"));
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Open" }).where(eq(note.id, "b")),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Done" }).where(eq(note.id, "a")),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ subtitle: "Unrelated" }).where(eq(note.id, "a")),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ scope: "inbox" }).where(eq(note.id, "c")),
    );
    const changes = (await next).flatMap((page) =>
        page.changes.map((change) => [change.operation, change.row["id"]]),
    );
    expect(changes).toEqual([
        ["insert", "b"],
        ["delete", "a"],
        ["insert", "c"],
    ]);
});

test("read a table fed late as of an earlier position", async () => {
    // store a task, and follow notes alone past a position
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const row = {
        id: "t",
        scope: "inbox",
        projectId: null,
        state: "open" as const,
        rank: 1,
        points: null,
        title: "before",
        isSecret: false,
    };
    await database.transaction((transaction) => transaction.insert(task).values(row).execute());
    const feed = new Feed(database, [note]);
    const signal = AbortSignal.timeout(5000);
    const notes = feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal);
    const readUntil = async (isLast: (page: Page) => boolean) => {
        while (!isLast(await nextValue(notes))) {
            // read on
        }
    };
    await readUntil((page) => page.complete);
    const position = await database.log.position();

    // rename the task beside a note, and wait for the note
    const rename = async (title: string) => {
        await database.transaction(async (transaction) => {
            await transaction.update(task).set({ title }).where(eq(task.id, "t"));
            await transaction.insert(note).values({ ...first, id: title });
        });
        await readUntil((page) => page.changes.length > 0);
    };

    // read the task at the position, by a statement and by its key, before and after feeding tasks
    const titles = async () => {
        const at = feed.at(position);
        const rows = await at.rows(task, { where: { id: "t" } });
        const looked = await at.lookup(task, ["id"], [["t"]]);

        return [...rows, ...looked.flat()].map(({ title }) => title);
    };
    await rename("outside");
    const outside = await titles();
    feed.declare([task]);
    await rename("inside");
    expect({ outside, inside: await titles(), subscribers: feed.inspect().subscribers }).toEqual({
        outside: ["before", "before"],
        inside: ["before", "before"],
        subscribers: 1,
    });
});

test("feed tables declared while reading", async () => {
    // read notes for a caught-up stream, then feed tasks as well
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const signal = AbortSignal.timeout(5000);
    const notes = feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal);
    await take(notes, (page) => page.complete);
    feed.declare([task]);

    // stream a task added after the declaration
    const query = { tasks: { table: task, scopes: ["inbox"] } };
    const tasks = feed.subscribe(query, undefined, signal);
    const snapshot = nth(await take(tasks, (page) => page.complete), 0);
    const following = feed.subscribe(query, snapshot.position, signal);
    const next = take(following, (page) => page.changes.length > 0);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(task).values({
                id: "t",
                scope: "inbox",
                projectId: null,
                state: "open",
                rank: 1,
                points: null,
                title: "Task",
                isSecret: false,
            }),
    );
    const changes = (await next).flatMap((page) =>
        page.changes.map((change) => [change.table, change.operation, change.row["id"]]),
    );
    expect({ tables: feed.tables.length, snapshot: snapshot.changes, changes }).toEqual({
        tables: 2,
        snapshot: [],
        changes: [[task[TABLE].sqlName, "insert", "t"]],
    });
});

test("end a stream over a replaced table", async () => {
    // follow the notes, and replace their table between two writes
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal);
    const opened = nth(await take(pages, (page) => page.complete), -1);
    const other = defineNote();
    const write = async (table: typeof note, id: string) =>
        await database.transaction(
            async (transaction) => await transaction.insert(table).values({ ...first, id }),
        );
    await write(note, "before");
    feed.declare([other]);
    await write(other, "after");

    // read the stream to its end, then resume over the new table
    const rest: Page[] = [];
    for await (const page of pages) {
        rest.push(page);
    }
    const last = nth([opened, ...rest], -1).position;
    const query = { notes: { table: other, scopes: ["inbox"] } };
    const resumed = await take(feed.subscribe(query, last, signal), (page) => page.complete);
    const ids = [...rest, ...resumed].flatMap((page) => page.changes.map(({ row }) => row["id"]));

    expect({ ids, tables: feed.tables }).toEqual({ ids: ["before", "after"], tables: [other] });
});

test("read a replaced table", async () => {
    // read the notes once before and after replacing their table
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const read = async (table: typeof note) =>
        await feed.read(
            { notes: { table, scopes: ["inbox"] } },
            EVERYONE,
            undefined,
            async (dataflow) => dataflow.nodes.map((node) => node.table),
        );
    const other = defineNote();
    const before = await read(note);
    feed.declare([other]);

    expect({ before, after: await read(other) }).toEqual({ before: [note], after: [other] });
});

test("page large snapshots", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { pageSize: 4 });
    const ids = Array.from({ length: 10 }, (_, index) => `n${String(index).padStart(2, "0")}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values(ids.map((id) => ({ ...first, id }))),
    );

    // read three key-ordered pages
    const signal = AbortSignal.timeout(5000);
    const pages = await take(
        feed.subscribe({ notes: { table: note, scopes: ["inbox"] } }, undefined, signal),
        (page) => page.complete,
    );
    expect(pages.map((page) => [page.reset, page.complete, page.changes.length])).toEqual([
        [true, false, 4],
        [false, false, 4],
        [false, true, 2],
    ]);
    expect(pages.flatMap((page) => page.changes.map((change) => change.row["id"]))).toEqual(ids);
    expect(new Set(pages.map((page) => page.position.sequence)).size).toBe(1);
});

test("snapshot a resumed reader further behind than a feed's capacity", async () => {
    // keep three notes in a feed of sixteen rows, then retitle them twenty times
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { capacity: 16 });
    const ids = ["a", "b", "c"];
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values(ids.map((id) => ({ ...first, id }))),
    );
    const retitle = async (round: number) => {
        for (const id of ids) {
            await database.transaction(
                async (transaction) =>
                    await transaction
                        .update(note)
                        .set({ title: `Round ${round}` })
                        .where(eq(note.id, id)),
            );
        }
    };
    const nineteen = await database.log.position();
    for (let round = 1; round <= 19; round += 1) {
        await retitle(round);
    }
    const one = await database.log.position();
    await retitle(20);

    // resume a reader one round behind, then one nineteen rounds behind
    const query = { notes: { table: note, scopes: ["inbox"] } };
    const signal = AbortSignal.timeout(5000);
    const resumed = async (after: typeof one) =>
        (await take(feed.subscribe(query, after, signal), (page) => page.complete)).map((page) => [
            page.reset,
            page.changes.length,
        ]);

    // expect the near one replayed and the far one sent the three notes as a snapshot
    const head = (await database.log.position()).sequence;
    const [near, far] = [await resumed(one), await resumed(nineteen)];
    expect({
        behind: [head - one.sequence, head - nineteen.sequence],
        near,
        far: far.at(-1),
    }).toEqual({ behind: [9, 180], near: [[false, 3]], far: [true, 3] });
});

test("serve old and current subscribers", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { notes: { table: note, scopes: ["inbox"] } };
    const signal = AbortSignal.timeout(5000);
    const start = await database.log.position();

    // commit while a second subscriber catches up
    const current = feed.subscribe(query, start, signal);
    const seen = take(current, (page) => page.changes.some((change) => change.row["id"] === "b"));
    await database.transaction(async (transaction) => await transaction.insert(note).values(first));
    const behind = feed.subscribe(query, start, signal);
    const caught = take(behind, (page) => page.changes.some((change) => change.row["id"] === "b"));
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "b" }),
    );

    // deliver the same changes to both
    expect([idsOf(await seen), idsOf(await caught)]).toEqual([
        ["a", "b"],
        ["a", "b"],
    ]);
});

test("snapshot on a new epoch", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { notes: { table: note, scopes: ["inbox"] } };
    await database.transaction(async (transaction) => await transaction.insert(note).values(first));
    const signal = AbortSignal.timeout(5000);

    // continue within the epoch without a snapshot
    const before = await database.log.position();
    const resumed = feed.subscribe(query, before, signal);
    const continued = take(resumed, (page) => page.changes.length > 0);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "b" }),
    );
    const changed = (await continued).filter((page) => page.reset || page.changes.length > 0);
    expect(changed.map((page) => [page.reset, page.changes.length])).toEqual([[false, 1]]);

    // start over after a restore
    const renewed = await database.log.renew();
    const snapshot = nth(
        await take(feed.subscribe(query, before, signal), (page) => page.complete),
        0,
    );
    expect([snapshot.reset, snapshot.position.epoch, snapshot.changes.length]).toEqual([
        true,
        renewed,
        2,
    ]);
});

test("follow the head in merged pages", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "a" }),
    );

    // follow with merged pages until the notes are read
    const following = new AbortController();
    const pages = feed.subscribe(
        { notes: { table: note, scopes: ["inbox"] } },
        undefined,
        following.signal,
        { every: 10 },
    );
    const snapshot = await simulation.wait(until(pages, (page) => page.complete));

    // rename, add, remove and add notes
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")),
    );
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "b" }),
    );
    await database.transaction(
        async (transaction) => await transaction.delete(note).where(eq(note.id, "b")),
    );
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "c" }),
    );
    const followed = await simulation.wait(
        until(pages, (page) => page.changes.some((change) => change.row["id"] === "c")),
    );
    following.abort();

    // store each note as the pages leave it
    const notes = new Map<unknown, unknown>();
    for (const change of [...snapshot, ...followed].flatMap((page) => page.changes)) {
        // forget a deleted note
        if (change.operation === "delete") {
            notes.delete(change.row["id"]);
        }
        // leave an entered or changed note unchanged
        else {
            notes.set(change.row["id"], change.row["title"]);
        }
    }
    expect([...notes]).toEqual([
        ["a", "Renamed"],
        ["c", "First"],
    ]);
});

test("continue past stopped readers", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"] };
    const signal = AbortSignal.timeout(5000);

    // let one subscriber stop after its snapshot
    const idle = feed.subscribe({ query }, undefined, signal);
    await idle.next();
    const busy = feed.subscribe({ query }, undefined, signal);
    await busy.next();
    for (let index = 0; index < 20; index += 1) {
        await database.transaction(
            async (transaction) =>
                await transaction.insert(note).values({ ...first, id: `n${index}` }),
        );
        expect((await busy.next()).done).toBe(false);
    }
});

test("end subscribers on close", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"] };
    const signal = AbortSignal.timeout(5000);
    const closed = ["CONNECTION_UNAVAILABLE", "the connection is unavailable: closing or closed"];

    // follow the head with one subscriber page by page and one through merged pages
    const plain = feed.subscribe({ query }, undefined, signal);
    await until(plain, (page) => page.complete);
    const merged = feed.subscribe({ query }, undefined, signal, { every: 10 });
    await until(merged, (page) => page.complete);
    await database.transaction(async (transaction) => await transaction.insert(note).values(first));
    await until(plain, (page) => page.changes.length > 0);
    await until(merged, (page) => page.changes.length > 0);

    // close the database under both, wait for the feed to fail, and let rejections propagate
    await database.close();
    const failure = await failureOf(feed.next(feed.sequence, signal));
    await simulation.idle();

    // end both subscribers with the closed connection, any page read first carrying no change
    const ended = await Promise.all([plain, merged].map((pages) => endOf(pages)));
    expect([
        failure,
        ended.map(({ failure: end }) => end),
        ended.flatMap(({ changes }) => changes),
    ]).toEqual([closed, [closed, closed], []]);
});

test("reuse unchanged ordered rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = {
        table: note,
        scopes: ["inbox"],
        orderBy: { title: "asc" },
    } satisfies Query;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Apples" },
                { ...first, id: "b", title: "Bread" },
                { ...first, id: "c", title: "Cheese" },
            ]),
    );

    // read the rows and rename the first one past the others
    const watching = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    const { value: initial } = await nextValue(watching);
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Dates" }).where(eq(note.id, "a")),
    );
    const { value: renamed } = await nextValue(watching);
    await watching.return(undefined);

    // reuse the unchanged rows as the same objects, and place the renamed one last
    expect([
        renamed.map((item) => [item.row["id"], item.row["title"]]),
        renamed[0] === initial[1],
        renamed[1] === initial[2],
        renamed[2] === initial[0],
    ]).toEqual([
        [
            ["b", "Bread"],
            ["c", "Cheese"],
            ["a", "Dates"],
        ],
        true,
        true,
        false,
    ]);
});

test("read commits at once", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"], orderBy: { title: "asc" } } satisfies Query;

    // keep the feed following the log through a watcher
    const watching = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    expect((await nextValue(watching)).value).toEqual([]);

    // commit a note, then read the query at once, before the watcher's next value
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "a", title: "Apples" }]),
    );
    const read = await feed.read({ notes: query }, EVERYONE, undefined, (dataflow) =>
        dataflow.read("notes"),
    );
    await watching.return(undefined);

    // read the committed note
    expect(read.map((item) => item.row["title"])).toEqual(["Apples"]);
});

test("watch commits at once", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"], orderBy: { title: "asc" } } satisfies Query;

    // keep the feed following the log through a watcher
    const watching = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    expect((await nextValue(watching)).value).toEqual([]);

    // commit a note, then start a second watch at once, before the feed reads the commit
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "a", title: "Apples" }]),
    );
    const second = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    const next = nextValue(second);
    const head = await database.log.position();
    const value = await next;
    await second.return(undefined);
    await watching.return(undefined);

    // decide the second watch's first value at the commit
    expect({
        titles: value.value.map((item) => item.row["title"]),
        position: value.position,
    }).toEqual({ titles: ["Apples"], position: head });
});

test("decide a watch again at a beat", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"], orderBy: { title: "asc" } } satisfies Query;

    // watch the inbox, then commit a note elsewhere and beat
    const watching = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    const initial = await nextValue(watching);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "a", scope: "archive" }]),
    );
    const committed = await database.log.position();
    await feed.next(committed.sequence - 1, AbortSignal.timeout(5000));
    feed.beat();
    const beaten = await nextValue(watching);
    await watching.return(undefined);

    // yield the same items again at the commit's position
    expect([beaten.value === initial.value, beaten.position]).toEqual([true, committed]);
});

test("settle once every watch decided a commit", async () => {
    // watch the inbox in two orders, and the archive
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const closing = new AbortController();
    const events: string[] = [];
    const opened = Promise.withResolvers<void>();
    const follow = async (name: string, query: Query) => {
        for await (const { value } of feed.watch(name, query, EVERYONE, closing.signal)) {
            const titles = value.map((item) => schema.string().parse(item.row["title"]));
            events.push([name, ...titles].join(" "));
            if (events.length === watching.length) {
                opened.resolve();
            }
        }
    };
    const watching: Promise<void>[] = [
        follow("up", { table: note, scopes: ["inbox"], orderBy: { title: "asc" } }),
        follow("down", { table: note, scopes: ["inbox"], orderBy: { title: "desc" } }),
        follow("archive", { table: note, scopes: ["archive"], orderBy: { title: "asc" } }),
    ];

    // wait until a sequence settles
    const settled = async (sequence: number) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const check = () => (feed.isSettled(sequence) ? resolve() : undefined);
        const stop = feed.listen(check);
        check();
        await promise.finally(stop);
    };
    await opened.promise;
    events.length = 0;

    // write two notes in one commit, then one no watch reads
    const stop = feed.listen(() => events.push("settled"));
    const write = async (rows: readonly Partial<typeof first>[]) => {
        await database.transaction(
            async (transaction) =>
                await transaction.insert(note).values(rows.map((row) => ({ ...first, ...row }))),
        );
        const { sequence } = await database.log.position();
        await settled(sequence);
    };
    await write([
        { id: "a", title: "Apples" },
        { id: "b", title: "Bread" },
    ]);
    await write([{ id: "c", scope: "outbox", title: "Cheese" }]);
    stop();
    closing.abort();
    await Promise.allSettled(watching);

    // settle after both results, and after the commit without any
    expect(events.slice(0, 2).toSorted()).toEqual(["down Bread Apples", "up Apples Bread"]);
    expect(events.slice(2)).toEqual(["settled", "settled"]);
});

test("reuse lists until changed", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"], orderBy: { title: "asc" } } satisfies Query;
    const read = () =>
        feed.read({ notes: query }, EVERYONE, undefined, (dataflow) => dataflow.read("notes"));

    // read the notes twice, then once after a note commits
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "a", title: "Apples" }]),
    );
    const earlier = await read();
    const second = await read();
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "b", title: "Bread" }]),
    );
    const third = await read();

    // expect the same list until the commit, then a new one with both notes
    expect({
        isKept: second === earlier,
        isNew: third !== second,
        titles: third.map((item) => item.row["title"]),
    }).toEqual({ isKept: true, isNew: true, titles: ["Apples", "Bread"] });
});

test("reuse lists of many watches", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const ids = Array.from({ length: WATCHES }, (_, index) => `note-${index}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values(ids.map((id) => ({ ...first, id, title: id }))),
    );

    // watch each note by a query of its own
    const signal = AbortSignal.timeout(5000);
    const queries = ids.map((id) => ({ table: note, scopes: ["inbox"], where: { id } }) as const);
    const watches = queries.map((query) => feed.watch("notes", query, EVERYONE, signal));
    const watched = await Promise.all(watches.map((watch) => nextValue(watch)));

    // read every query again, which gives the list its watch reads
    const read = await Promise.all(
        queries.map((query) =>
            feed.read({ notes: query }, EVERYONE, undefined, (dataflow) => dataflow.read("notes")),
        ),
    );
    const reloaded = ids.filter((_, index) => read[index] !== nth(watched, index).value);
    await Promise.all(watches.map((watch) => watch.return(undefined)));

    // expect each note once, from a dataflow that stayed
    expect(read.map((items) => items.map((item) => item.row["id"]))).toEqual(ids.map((id) => [id]));
    expect(reloaded).toEqual([]);
});

test("delete an unwatched list among watches", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const { clock } = simulation;
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const read = () =>
        feed.read({ notes: { table: note, scopes: ["outbox"] } }, EVERYONE, undefined, (dataflow) =>
            dataflow.read("notes"),
        );

    // read one scope once, and watch another
    const earlier = await read();
    const query = { table: note, scopes: ["inbox"] } satisfies Query;
    const watching = feed.watch("notes", query, EVERYONE, AbortSignal.timeout(5000));
    await nextValue(watching);

    // read the watched scope alone after two minutes
    await simulation.jump(clock.now() + 120_000);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([{ ...first, id: "a", title: "Apples" }]),
    );
    let watched = await nextValue(watching);
    while (watched.value.length === 0) {
        watched = await nextValue(watching);
    }

    // expect the other list to load again
    expect((await read()) === earlier).toBe(false);
    await watching.return(undefined);
});

test("watch nested includes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const query = {
        table: project,
        scopes: ["inbox"],
        relations,
        orderBy: { name: "asc" },
        with: { tasks: { orderBy: { rank: "asc" } } },
    } satisfies Query;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(project).values([
                { id: "home", scope: "inbox", name: "Home" },
                { id: "work", scope: "inbox", name: "Work" },
            ]),
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(task)
                .values([
                    taskOf("dishes", "home", 1),
                    taskOf("laundry", "home", 2),
                    taskOf("report", "work", 1),
                ]),
    );

    // read both projects and move the first home task last
    const watching = feed.watch("projects", query, EVERYONE, AbortSignal.timeout(5000));
    const { value: initial } = await nextValue(watching);
    await database.transaction(
        async (transaction) =>
            await transaction.update(task).set({ rank: 3 }).where(eq(task.id, "dishes")),
    );
    const { value: moved } = await nextValue(watching);
    await watching.return(undefined);

    // reorder the home project's tasks, and reuse the work project and its tasks as before
    expect([
        moved.map((item) => tasksOf(item).map((entry) => entry.row["title"])),
        moved[1] === initial[1],
        moved[0] === initial[0],
        tasksOf(nth(moved, 0))[0] === tasksOf(nth(initial, 0))[1],
    ]).toEqual([[["laundry", "dishes"], ["report"]], true, false, true]);
});

test("watch JSON column objects", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [board, card] });
    const feed = new Feed(database, [board, card]);
    const query = {
        table: board,
        scopes: ["inbox"],
        relations: BOARD_RELATIONS,
        with: { cards: { orderBy: { id: "asc" } } },
    } satisfies Query;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(board).values({
                id: "plan",
                scope: "inbox",
                layout: { id: "grid", columns: 3 },
                steps: [{ id: "draft" }, { id: "review" }],
            }),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(card).values([
                { id: "one", scope: "inbox", boardId: "plan" },
                { id: "two", scope: "inbox", boardId: "plan" },
            ]),
    );

    // read the board with its cards
    const watching = feed.watch("boards", query, EVERYONE, AbortSignal.timeout(5000));
    const {
        value: [read],
    } = await nextValue(watching);
    await watching.return(undefined);

    // store the JSON values in the row and the cards apart from them
    expect([
        read?.row,
        Object.keys(read?.with ?? {}),
        (read?.with["cards"] ?? []).map((entry) => entry.row["id"]),
    ]).toEqual([
        {
            id: "plan",
            scope: "inbox",
            layout: { id: "grid", columns: 3 },
            steps: [{ id: "draft" }, { id: "review" }],
        },
        ["cards"],
        ["one", "two"],
    ]);
});

test("resume past unfed commits", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const query = { table: note, scopes: ["inbox"] };
    await database.transaction(async (transaction) => await transaction.insert(note).values(first));

    // continue the feed reading from the snapshot's position
    const signal = AbortSignal.timeout(5000);
    const reading = feed.subscribe({ notes: query }, undefined, signal);
    const snapshot = await nextValue(reading);

    // commit to another table and resume from the snapshot's position
    await database.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" }),
    );
    const [resumed] = await take(
        feed.subscribe({ notes: query }, snapshot.position, signal),
        (page) => page.complete,
    );
    await reading.return(undefined);
    expect([snapshot.complete, resumed]).toEqual([
        true,
        {
            reset: false,
            complete: true,
            changes: [],
            position: await database.log.position(),
        },
    ]);
});

test("serve many streams from one read", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // count a sole writer's statements, which knows each commit's head without reading it
    const database = await open({ simulation, dialect: "sqlite" });
    const query = { table: note, scopes: ["inbox"] };

    // commit once, so the connection knows when its log next compacts before counting
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "warm" }),
    );

    // snapshot the query in some streams, then count the source's statements per commit
    const cost = async (streams: number, prefix: string) => {
        const feed = new Feed(database, [note]);
        const controller = new AbortController();
        const received = Array.from({ length: streams }, () => new Set<unknown>());
        const snapshots = received.map(() => Promise.withResolvers<void>());
        const following = received.map(async (ids, index) => {
            const pages = feed.subscribe({ notes: query }, undefined, controller.signal);
            for await (const page of pages) {
                page.changes.forEach((change) => ids.add(change.row["id"]));
                if (page.complete) {
                    nth(snapshots, index).resolve();
                }
                if (
                    [...ids].filter((id) => String(id).startsWith(prefix)).length === STRESS_COMMITS
                ) {
                    return;
                }
            }
        });
        await Promise.all(snapshots.map((snapshot) => snapshot.promise));
        const before = await Recording.read(simulation.telemetry);
        for (let index = 0; index < STRESS_COMMITS; index++) {
            await database.transaction(
                async (transaction) =>
                    await transaction.insert(note).values({ ...first, id: `${prefix}-${index}` }),
            );
        }
        await Promise.all(following);
        controller.abort();

        return (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database));
    };
    const single = await cost(1, "single");
    const many = await cost(STRESS_STREAMS, "many");

    // spend a transaction, an insert and a log read per commit
    expect([single, many]).toEqual([STRESS_COMMITS * 3, STRESS_COMMITS * 3]);
});

/** Boards with JSON columns of an object and a list of objects. */
const board = defineTable(
    "board",
    {
        /** The board identity. */
        id: text("id").primaryKey(),
        /** The folder the board lives in. */
        scope: text("scope").notNull(),
        /** The layout, an object. */
        layout: json(
            "layout",
            schema.object({ id: schema.string(), columns: schema.number() }),
        ).notNull(),
        /** The steps, a list of objects. */
        steps: json("steps", schema.array(schema.object({ id: schema.string() }))).notNull(),
    },
    { log: {} },
);

/** Cards of boards. */
const card = defineTable(
    "card",
    {
        /** The card identity. */
        id: text("id").primaryKey(),
        /** The folder the card lives in. */
        scope: text("scope").notNull(),
        /** The board the card is on. */
        boardId: text("board_id").notNull(),
    },
    { log: {} },
);

/** The cards of a board. */
const BOARD_RELATIONS = defineRelations({ board, card }, (relate) => ({
    board: { cards: relate.many.card({ from: relate.board.id, to: relate.card.boardId }) },
}));

/** List the row identifiers some pages change. */
function idsOf(pages: readonly Page[]): unknown[] {
    return pages.flatMap((page) => page.changes.map((change) => change.row["id"]));
}

/** Build an open task of a project. */
function taskOf(id: string, projectId: string, rank: number) {
    return {
        id,
        scope: "inbox",
        projectId,
        state: "open" as const,
        rank,
        points: null,
        title: id,
        isSecret: false,
    };
}

/** Read the included tasks of a project item. */
function tasksOf(item: Item): readonly Item[] {
    return item.with["tasks"] ?? [];
}

/** Read a subscriber's pages to its end: its failure, if any, and the changes read. */
async function endOf(
    pages: AsyncIterator<Page>,
): Promise<{ readonly failure: unknown; readonly changes: readonly unknown[] }> {
    const changes: unknown[] = [];
    for (;;) {
        // read the next page, or the failure once a read fails
        const read = await pages.next().then(
            (result) => ({ result }),
            (error: unknown) => ({
                failure: DatabaseError.is(error) ? [error.reason, error.message] : error,
            }),
        );

        // answer the failure
        if ("failure" in read) {
            return { failure: read.failure, changes };
        }
        // answer a clean end
        else if (read.result.done === true) {
            return { failure: undefined, changes };
        }
        // take a page's changes and read on
        else {
            changes.push(...read.result.value.changes);
        }
    }
}

/** Read the code and message of a read's database failure, absent once it succeeds. */
function failureOf(read: Promise<unknown>): Promise<unknown> {
    return read.then(
        () => undefined,
        (error: unknown) => (DatabaseError.is(error) ? [error.reason, error.message] : error),
    );
}

test("end drained waiting streams", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow the inbox's notes to their snapshot, then resume from its position with a drain
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const { signal } = new AbortController();
    const snapshots = feed.subscribe(
        { notes: { table: note, scopes: ["inbox"] } },
        undefined,
        signal,
    );
    let snapshot = await nextValue(snapshots);
    while (!snapshot.complete) {
        snapshot = await nextValue(snapshots);
    }
    await snapshots.return(undefined);
    const drain = new AbortController();
    const pages = feed.subscribe(
        { notes: { table: note, scopes: ["inbox"] } },
        snapshot.position,
        signal,
        { drain: drain.signal },
    );

    // drain it while it waits, and read it to its end
    const read: Page[] = [];
    const reading = (async () => {
        for await (const page of pages) {
            read.push(page);
        }
    })();
    await simulation.scheduler.yield();
    drain.abort();
    await reading;
    expect(read).toEqual([
        { reset: false, complete: true, changes: [], position: snapshot.position },
    ]);
});

test("place head-resumed streams", async () => {
    // commit a note, then resume the inbox's notes at the head with a heartbeat a minute away
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const database = await open({ simulation });
    const feed = new Feed(database, [note], { heartbeat: 60_000 });
    await database.transaction(async (transaction) => await transaction.insert(note).values(first));
    const head = await database.log.position();
    const pages = feed.subscribe(
        { notes: { table: note, scopes: ["inbox"] } },
        head,
        AbortSignal.timeout(5000),
    );

    // read the first page before the clock moves
    const placed = await nextValue(pages);
    expect({ placed, now: simulation.clock.now() }).toEqual({
        placed: { reset: false, complete: true, changes: [], position: head },
        now: 1000,
    });
});

test("reshape an open stream", async () => {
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

    // record a follower's request of the open notes, and stream it under that request
    const caller = "follower";
    const asked = async (title: string) =>
        Subscription.request(
            database,
            {
                name: "notes",
                publication: "notes",
                scope: "inbox",
                target: "inbox",
                parameters: { title },
                revision: await database.log.position(),
            },
            caller,
        );
    await asked("Open");
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe(await notesQueries({ title: "Open" }), undefined, signal, {
        request: {
            feed,
            key: { name: "notes", scope: "inbox", target: "inbox", caller },
            parameters: { title: "Open" },
            queries: notesQueries,
        },
    });
    const snapshot = await nextValue(pages);

    // ask for the done notes, and receive the move with the parameters it reflects
    const moved = nextValue(pages);
    await asked("Done");
    const page = await moved;
    expect({
        snapshot: snapshot.changes.map((change) => change.row["id"]),
        moved: page.changes.map((change) => [change.operation, change.row["id"]]),
        parameters: page.parameters,
    }).toEqual({
        snapshot: ["a"],
        moved: [
            ["delete", "a"],
            ["insert", "b"],
        ],
        parameters: { title: "Done" },
    });
});

test("reshape an open stream onto queries reading other tables", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [board, card, ...replicaTables] });
    const feed = new Feed(database, [board, card]);
    await database.transaction(async (transaction) => {
        const layout = { id: "grid", columns: 3 };
        await transaction.insert(board).values([
            { id: "plan", scope: "inbox", layout, steps: [] },
            { id: "spare", scope: "inbox", layout, steps: [] },
        ]);
        await transaction.insert(card).values({ id: "one", scope: "inbox", boardId: "plan" });
    });

    // record a follower's request of every board, and stream it under that request
    const caller = "follower";
    const asked = async (parameters: JsonObject) =>
        Subscription.request(
            database,
            {
                name: "boards",
                publication: "boards",
                scope: "inbox",
                target: "inbox",
                parameters,
                revision: await database.log.position(),
            },
            caller,
        );
    await asked({});
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe(await boardsQueries({}), undefined, signal, {
        request: {
            feed,
            key: { name: "boards", scope: "inbox", target: "inbox", caller },
            parameters: {},
            queries: boardsQueries,
        },
    });
    const snapshot = await nextValue(pages);

    // ask for the boards holding a card, which reads the cards, and receive the move
    const moved = nextValue(pages);
    await asked({ card: "one" });
    const page = await moved;
    expect({
        snapshot: snapshot.changes.map((change) => change.row["id"]),
        moved: page.changes.map((change) => [change.operation, change.row["id"]]),
        parameters: page.parameters,
    }).toEqual({
        snapshot: ["plan", "spare"],
        moved: [["delete", "spare"]],
        parameters: { card: "one" },
    });
});

test("reshape before opening", async () => {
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

    // record a follower's request of the open notes, then of the done ones, and stream the open ones under it
    const caller = "follower";
    const asked = async (title: string) =>
        Subscription.request(
            database,
            {
                name: "notes",
                publication: "notes",
                scope: "inbox",
                target: "inbox",
                parameters: { title },
                revision: await database.log.position(),
            },
            caller,
        );
    await asked("Open");
    await asked("Done");
    const signal = AbortSignal.timeout(5000);
    const pages = feed.subscribe(await notesQueries({ title: "Open" }), undefined, signal, {
        request: {
            feed,
            key: { name: "notes", scope: "inbox", target: "inbox", caller },
            parameters: { title: "Open" },
            queries: notesQueries,
        },
    });
    const snapshot = await nextValue(pages);

    // receive the move to the done notes with the parameters it reflects, unasked again
    const page = await nextValue(pages);
    expect({
        snapshot: snapshot.changes.map((change) => change.row["id"]),
        moved: page.changes.map((change) => [change.operation, change.row["id"]]),
        parameters: page.parameters,
    }).toEqual({
        snapshot: ["a"],
        moved: [
            ["delete", "a"],
            ["insert", "b"],
        ],
        parameters: { title: "Done" },
    });
});

test("reopen on moved queries with a snapshot", async () => {
    // reopen the first notes and the open ones as the first notes and the done ones
    const reopened = await reopen(
        { first: FIRST_TWO, open: titled("Open") },
        { first: FIRST_TWO, done: titled("Done") },
    );

    // hydrate the queries once at the head, replacing the previous rows
    expect(reopened).toEqual({
        rows: reopened.fresh,
        fresh: ["a", "c", "d"],
        openings: ["reshape"],
        hydrated: 2,
    });
});

test("reopen on fewer queries", async () => {
    // reopen the first notes and the open ones as the first notes alone
    const reopened = await reopen({ first: FIRST_TWO, open: titled("Open") }, { first: FIRST_TWO });

    // hydrate the query once at the head, replacing the previous rows
    expect(reopened).toEqual({
        rows: reopened.fresh,
        fresh: ["a", "c"],
        openings: ["reshape"],
        hydrated: 1,
    });
});

test("resume includes with their changes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const queries = {
        projects: {
            table: project,
            scopes: ["inbox"],
            relations,
            with: { tasks: { orderBy: { rank: "asc" } } },
        },
        open: { table: task, scopes: ["inbox"], where: { state: "open" } },
    } satisfies Record<string, Query>;
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "home", scope: "inbox", name: "Home" });
        await transaction.insert(task).values([taskOf("dishes", "home", 1)]);
    });

    // follow the queries to their snapshot, then write past its position
    const signal = AbortSignal.timeout(5000);
    const held = await take(feed.subscribe(queries, undefined, signal), isComplete);
    const after = nth(held, -1).position;
    await database.transaction(
        async (transaction) => await transaction.insert(task).values(taskOf("laundry", "home", 2)),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.update(task).set({ state: "done" }).where(eq(task.id, "dishes")),
    );

    // resume from the position, reading to the first completed page
    const spans = simulation.telemetry.spans.length;
    const resumed = await Array.fromAsync(
        feed.subscribe(queries, after, signal, { drain: AbortSignal.abort() }),
    );
    const read = simulation.telemetry.spans.slice(spans);
    const openings = simulation.telemetry.logs
        .map((record) => record.attributes["destack.stream.opening"])
        .filter((opening) => opening !== undefined);
    const fresh = await take(feed.subscribe(queries, undefined, signal), isComplete);

    // send the changed rows alone, reading the changes and each table's earlier images from the log
    expect({
        openings,
        resets: resumed.map((page) => page.reset),
        changed: resumed.flatMap((page) =>
            page.changes.map((change) => [change.operation, change.row["id"]]),
        ),
        rows: replayed([...held, ...resumed]),
        hydrated: read.filter((span) => span.name === "destack.evaluation.hydrate").length,
        ownReads: read.filter(
            (span) =>
                span.name === "destack.log.read" && span.attributes["destack.log.reader"] === "own",
        ).length,
    }).toEqual({
        openings: ["resume"],
        resets: [false],
        changed: [
            ["insert", "laundry"],
            ["update", "dishes"],
        ],
        rows: replayed(fresh),
        hydrated: 0,
        ownReads: 3,
    });
});

test("resume a limited query without rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const queries = {
        first: { table: task, scopes: ["inbox"], orderBy: { rank: "asc" }, limit: 2 },
    } satisfies Record<string, Query>;
    await database.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "home", scope: "inbox", name: "Home" });
        await transaction
            .insert(task)
            .values([taskOf("a", "home", 1), taskOf("b", "home", 2), taskOf("c", "home", 3)]);
    });

    // follow the first rows, then resume without a change
    const signal = AbortSignal.timeout(5000);
    const changes = await take(feed.subscribe(queries, undefined, signal), isComplete);
    const after = nth(changes, -1).position;
    const resumed = await Array.fromAsync(
        feed.subscribe(queries, after, signal, { drain: AbortSignal.abort() }),
    );

    expect({
        openings: simulation.telemetry.logs
            .map((record) => record.attributes["destack.stream.opening"])
            .filter((opening) => opening !== undefined),
        hydrated: simulation.telemetry.spans.filter(
            (span) => span.name === "destack.dataflow.hydrate",
        ).length,
        resumed,
    }).toEqual({
        openings: ["resume"],
        hydrated: 1,
        resumed: [{ reset: false, complete: true, changes: [], position: after }],
    });
});

test("refuse a stream over an upstream", async () => {
    // read a database whose groups come from its source
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    const upstream = { watches: [], groups: async () => [], group: () => undefined };
    const feed = new Feed(database, [note], { upstream });

    const pages = feed.subscribe({ notes: titled("Open") }, undefined, AbortSignal.timeout(5000));
    await expect(pages.next()).rejects.toThrow(
        new TypeError("a feed with an upstream serves watches alone"),
    );
});

test("skip the advance span on unwatched commits", async () => {
    // open a feed over an inbox with one project
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [project, task]);
    const queries = { tasks: { table: task, scopes: ["inbox"] } } satisfies Record<string, Query>;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "home", scope: "inbox", name: "Home" }),
    );

    // follow the tasks and the inbox's commits to the snapshot
    const pages = feed.subscribe(queries, undefined, AbortSignal.timeout(5000), {
        scopes: ["inbox"],
    });
    await simulation.wait(until(pages, isComplete));
    const spans = simulation.telemetry.spans.length;

    // commit a project, then a task, reading each commit's completed page
    const commits = [
        () =>
            database.transaction(async (transaction) => {
                await transaction
                    .update(project)
                    .set({ name: "House" })
                    .where(eq(project.id, "home"));
            }),
        () =>
            database.transaction(async (transaction) => {
                await transaction.insert(task).values(taskOf("dishes", "home", 1));
            }),
    ];
    const read: Page[][] = [];
    for (const commit of commits) {
        await commit();
        const position = await database.log.position();
        read.push(
            await simulation.wait(
                until(
                    pages,
                    (page) => isComplete(page) && page.position.sequence >= position.sequence,
                ),
            ),
        );
    }
    await pages.return(undefined);

    // publish both positions, spanning only the task's advance
    expect({
        changes: read.map((taken) =>
            taken.flatMap((page) => page.changes.map((change) => change.row["id"])),
        ),
        advances: simulation.telemetry.spans
            .slice(spans)
            .filter((span) => span.name === "destack.evaluation.advance").length,
    }).toEqual({ changes: [[], ["dishes"]], advances: 1 });
});

/** Reopen a subscriber of previous queries on others after a change, against a fresh snapshot. */
async function reopen(
    previous: Readonly<Record<string, Query>>,
    queries: Readonly<Record<string, Query>>,
) {
    // write the notes, and hold the previous queries' rows at the position
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "a", title: "Done" },
                { ...first, id: "b", title: "Open" },
                { ...first, id: "c", title: "Open" },
                { ...first, id: "d", title: "Done" },
            ]),
    );
    const signal = AbortSignal.timeout(5000);
    const held = await take(feed.subscribe(previous, undefined, signal), isComplete);
    const after = nth(held, -1).position;

    // move a note past the position, then reopen on the queries from it
    await database.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Done" }).where(eq(note.id, "c")),
    );
    const spans = simulation.telemetry.spans.length;
    const moved = await Array.fromAsync(
        feed.subscribe(queries, after, signal, { isMoved: true, drain: AbortSignal.abort() }),
    );
    const hydrated = simulation.telemetry.spans
        .slice(spans)
        .filter((span) => span.name === "destack.dataflow.hydrate").length;
    const openings = simulation.telemetry.logs
        .map((record) => record.attributes["destack.stream.opening"])
        .filter((opening) => opening !== undefined);

    // take a fresh snapshot of the queries to compare with
    const fresh = await take(feed.subscribe(queries, undefined, signal), isComplete);

    return { rows: replayed([...held, ...moved]), fresh: replayed(fresh), openings, hydrated };
}

test("include committed pending mutations on a snapshot's final page", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation });
    const feed = new Feed(database, [note]);
    const audience: Audience = {
        ...EVERYONE,
        mutation: (caller, request) => (caller === "alice" ? request : undefined),
        request: (id) => ({ caller: "alice", request: id }),
    };

    // commit one of alice's pending mutations and one of bob's before the snapshot opens
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "alice", request: "m-1", results: ["ok"], steps: [] });
        await transaction.insert(note).values({ ...first, id: "a", title: "Alice" });
    });
    await database.transaction(async (transaction) => {
        transaction.log.record({ caller: "bob", request: "m-bob", results: ["ok"], steps: [] });
        await transaction.insert(note).values({ ...first, id: "b", title: "Bob" });
    });

    // take a snapshot with one committed and one uncommitted pending mutation id
    const signal = AbortSignal.timeout(5000);
    const pages = await take(
        feed.subscribe({ notes: { table: note, scopes: "every" } }, undefined, signal, {
            audience,
            pending: ["m-1", "m-uncommitted"],
        }),
        isComplete,
    );
    const final = nth(pages, -1);

    expect({
        rows: replayed(pages).toSorted(),
        mutations: final.mutations,
    }).toEqual({
        rows: ["a", "b"],
        mutations: ["m-1"],
    });
});

/** Report whether a page completes its position. */
function isComplete(page: Page): boolean {
    return page.complete;
}

/** Replay pages onto an empty replica, starting over on each snapshot, returning its row ids. */
function replayed(pages: readonly Page[]): string[] {
    const rows = new Set<string>();
    for (const page of pages) {
        // start over on a snapshot, which replaces the replica's rows
        if (page.reset) {
            rows.clear();
        }
        for (const change of page.changes) {
            const id = schema.string().parse(change.row["id"]);
            if (change.operation === "delete") {
                rows.delete(id);
            } else {
                rows.add(id);
            }
        }
    }

    return [...rows].toSorted();
}

/** Select the notes in the inbox with a title. */
function titled(title: string): Query {
    return { table: note, scopes: ["inbox"], where: { title } };
}

/** The first two notes in the inbox by title, a query deciding rows together. */
const FIRST_TWO: Query = { table: note, scopes: ["inbox"], orderBy: { title: "asc" }, limit: 2 };

/** Compile the queries of the notes in the inbox with the title a request's parameters ask for. */
async function notesQueries(parameters: JsonObject) {
    return {
        notes: {
            table: note,
            scopes: ["inbox"],
            where: { title: schema.string().parse(parameters["title"]) },
        },
    };
}

/** Compile the boards a request asks for: all of them, or those holding a card. */
async function boardsQueries(parameters: JsonObject) {
    const holding = parameters["card"];

    return {
        boards: {
            table: board,
            scopes: ["inbox"],
            relations: BOARD_RELATIONS,
            ...(typeof holding === "string" ? { where: { cards: { id: holding } } } : {}),
        },
    };
}

test("start over with other queries once another access decides", async () => {
    // follow the inbox's notes on two streams of one audience, which share an evaluation
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, scope: "inbox" }),
    );
    const feed = new Feed(database, [note]);
    let access = "before";
    const audience: Audience = { ...EVERYONE, digest: async () => access };
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const queries = { notes: { table: note, scopes: ["inbox"] } };
    const streams: Stream[] = [];
    const [moving, staying] = [0, 1].map(() =>
        feed.subscribe(queries, undefined, stopping.signal, {
            audience,
            opened: (stream) => streams.push(stream),
        }),
    );
    const pages = [present(moving, "a stream"), present(staying, "a stream")] as const;
    for (const each of pages) {
        while (!(await nextValue(each)).complete) {
            // read up to the complete page
        }
    }
    const waiting = pages.map((each) => nextValue(each));
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "b", scope: "inbox" }),
    );
    await Promise.all(waiting);

    // ask for other queries under another access
    access = "after";
    const archive = { archived: { table: note, scopes: ["archive"] } };
    nth(streams, 0).reshape(archive, { place: "archive" });
    const read: Page[] = [];
    do {
        read.push(await nextValue(pages[0]));
    } while (read.at(-1)?.complete !== true);

    // replace every row, with the parameters on the complete page
    expect(read.map((page) => [page.reset, page.complete, page.access, page.parameters])).toEqual([
        [true, true, "after", { place: "archive" }],
    ]);
});

test("apply other queries once the log dropped the stream's position", async () => {
    // follow the inbox's notes on two streams, which share an evaluation
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    const write = async (id: string) =>
        await database.transaction(
            async (transaction) =>
                await transaction.insert(note).values({ ...first, id, scope: "inbox" }),
        );
    await write("a");
    const feed = new Feed(database, [note]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());

    // read the access at no position before the log's start
    let logStart = 0;
    const audience: Audience = {
        ...EVERYONE,
        refresh: async ({ sequence }) => {
            if (sequence < logStart) {
                throw DatabaseError.of("CHANGES_NOT_FOUND", `changes after ${sequence} not found`);
            }
        },
    };
    const queries = { notes: { table: note, scopes: ["inbox"] } };
    const streams: Stream[] = [];
    const [slow, fast] = [0, 1].map(() =>
        feed.subscribe(queries, undefined, stopping.signal, {
            audience,
            opened: (stream) => streams.push(stream),
        }),
    );
    const pages = [present(slow, "a stream"), present(fast, "a stream")] as const;
    await Promise.all(pages.map(readRun));
    const waiting = pages.map(readRun);
    await write("b");
    await Promise.all(waiting);

    // let the fast stream read on alone, then drop the log's changes
    for (const id of ["c", "d", "e"]) {
        const next = readRun(pages[1]);
        await write(id);
        await next;
    }
    logStart = (await database.log.position()).sequence;

    // start over with the queries before, then move to the others with their parameters
    nth(streams, 0).reshape(
        { archived: { table: note, scopes: ["archive"] } },
        { place: "archive" },
    );
    const runs = [await readRun(pages[0]), await readRun(pages[0])];
    expect(runs.map((run) => run.map((page) => [page.reset, page.parameters]))).toEqual([
        [[true, undefined]],
        [[false, { place: "archive" }]],
    ]);
});

test("keep the queries of a stream as others leave its evaluation", async () => {
    // follow the inbox's notes on three streams, which share an evaluation
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    const write = async (id: string) =>
        await database.transaction(
            async (transaction) =>
                await transaction.insert(note).values({ ...first, id, scope: "inbox" }),
        );
    await write("a");
    const feed = new Feed(database, [note]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());

    // read the access at no position before the log's start
    let logStart = 0;
    const audience: Audience = {
        ...EVERYONE,
        refresh: async ({ sequence }) => {
            if (sequence < logStart) {
                throw DatabaseError.of("CHANGES_NOT_FOUND", `changes after ${sequence} not found`);
            }
        },
    };
    const queries = { notes: { table: note, scopes: ["inbox"] } };
    const streams: Stream[] = [];
    const [slow, moving, staying] = [0, 1, 2].map(() =>
        feed.subscribe(queries, undefined, stopping.signal, {
            audience,
            opened: (stream) => streams.push(stream),
        }),
    );
    const pages = [
        present(slow, "a stream"),
        present(moving, "a stream"),
        present(staying, "a stream"),
    ] as const;
    await Promise.all(pages.map(readRun));
    const waiting = pages.map(readRun);
    await write("b");
    await Promise.all(waiting);

    // let two streams read on, then drop the log's changes
    for (const id of ["c", "d", "e"]) {
        const next = [readRun(pages[1]), readRun(pages[2])];
        await write(id);
        await Promise.all(next);
    }
    logStart = (await database.log.position()).sequence;

    // move the slow stream, whose position is gone, then another one
    const archive = { archived: { table: note, scopes: ["archive"] } };
    nth(streams, 0).reshape(archive, { place: "archive" });
    await readRun(pages[0]);
    nth(streams, 1).reshape(archive, { place: "archive" });
    await readRun(pages[1]);

    // send the next note to the stream that stays
    const next = readRun(pages[2]);
    await write("f");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "g", scope: "archive" }),
    );
    expect((await next).flatMap(({ changes }) => changes.map(({ row }) => row["id"]))).toEqual([
        "f",
    ]);
});

/** List the titles that pages send. */
function titlesOf(pages: readonly Page[]): unknown[] {
    return pages.flatMap(({ changes }) => changes.map(({ row }) => row["title"]));
}

/** Read a stream's pages up to the next complete one. */
async function readRun(pages: AsyncGenerator<Page>): Promise<readonly Page[]> {
    const run: Page[] = [];
    do {
        run.push(await nextValue(pages));
    } while (run.at(-1)?.complete !== true);

    return run;
}

test("send every change to a stream that joins while an evaluation decides anew", async () => {
    // decide every row again at each change, holding the first decision once asked to
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    const write = async (title: string) =>
        await database.transaction(
            async (transaction) => await transaction.update(note).set({ title }),
        );
    await database.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, scope: "inbox" }),
    );
    let holding: PromiseWithResolvers<void> | undefined;
    let deciding = Promise.withResolvers<void>();
    const audience: Audience = {
        ...EVERYONE,
        invalidates: async (changes) => ({ ...Invalidation.none, all: changes }),
        candidates: async () => {
            const held = holding;
            holding = undefined;
            deciding.resolve();
            await held?.promise;

            return "all";
        },
    };
    const feed = new Feed(database, [note]);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const queries = { first: FIRST_TWO };
    const follow = () => feed.subscribe(queries, undefined, stopping.signal, { audience });
    const early = follow();
    await readRun(early);

    // hold the first stream's evaluation while it decides a change anew
    const held = Promise.withResolvers<void>();
    holding = held;
    deciding = Promise.withResolvers<void>();
    const changed = readRun(early);
    await write("Second");
    await deciding.promise;

    // let another stream arrive at the change and read on past the next one
    const late = follow();
    await readRun(late);
    deciding = Promise.withResolvers<void>();
    const next = readRun(late);
    await write("Third");
    await deciding.promise;
    held.resolve();

    // send the last title to both
    expect([titlesOf(await changed), titlesOf(await readRun(early)), titlesOf(await next)]).toEqual(
        [["Second"], ["Third"], ["Third"]],
    );
});

test("stop a stream that catches up without completing", async () => {
    // follow the inbox's notes to their snapshot, then write one more
    const database = await open({ simulation: testSimulation({ seed: 1, start: START }) });
    const feed = new Feed(database, [note]);
    const queries = { notes: { table: note, scopes: ["inbox"] } };
    const snapshots = feed.subscribe(queries, undefined, new AbortController().signal);
    let snapshot = await nextValue(snapshots);
    while (!snapshot.complete) {
        snapshot = await nextValue(snapshots);
    }
    await snapshots.return(undefined);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ ...first, id: "later", scope: "inbox" }),
    );

    // resume, stopping once the stream reads the change
    const stopping = new AbortController();
    const audience: Audience = {
        ...EVERYONE,
        invalidates: (changes) => {
            stopping.abort();

            return EVERYONE.invalidates(changes);
        },
    };
    const read: Page[] = [];
    for await (const page of feed.subscribe(queries, snapshot.position, stopping.signal, {
        audience,
    })) {
        read.push(page);
    }

    // complete no position whose rows were not sent
    expect(read).toEqual([]);
});

test("resume without resending", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const feed = new Feed(source, Workload.tables);
    await new Workload(new Random(13)).seed(source, 1500);

    // follow and reconnect from the position it arrived at
    const follower = new Follower(feed, { ...FILTERS, ...WINDOWS }, Workload.tables, {
        audience: AUDIENCE,
    });
    follower.start();
    await follower.wait(await source.log.position());
    const sent = follower.replica.pages.length;
    await follower.reconnect();
    await follower.wait(await source.log.position());

    // rebuild the windows without rows or a snapshot
    const resumed = follower.replica.pages.slice(sent);
    expect([
        resumed.some((resent) => resent.reset),
        resumed.flatMap((resent) => resent.changes),
    ]).toEqual([false, []]);
});

followRuns(
    seededRuns({
        chains: CHAINS,
        extras: COMPUTED,
        related: RELATED,
        lookups: LOOKUPS,
        rollups: ROLLUPS,
    }),
);

followRuns({
    "everything through a replica": {
        queries: EVERYTHING,
        seed: 17,
        bursts: 20,
        reconnect: 6,
        isReplicated: true,
    },
});

followRuns({
    "guarded columns": {
        queries: GUARDED,
        seed: 41,
        bursts: 20,
        reconnect: 6,
        audience: GUARDED_AUDIENCE,
    },
    "guarded columns decided in memory": {
        queries: GUARDED,
        seed: 43,
        bursts: 20,
        reconnect: 6,
        audience: GUARDED_MEMORY_AUDIENCE,
    },
    "guarded columns through a replica": {
        queries: GUARDED,
        seed: 47,
        bursts: 20,
        reconnect: 6,
        audience: GUARDED_AUDIENCE,
        isReplicated: true,
    },
});

readOnce("guarded columns", { queries: GUARDED, seed: 41, audience: GUARDED_AUDIENCE });
readOnce("guarded columns decided in memory", {
    queries: GUARDED,
    seed: 43,
    audience: GUARDED_MEMORY_AUDIENCE,
});
readOnce("related rows", { queries: { ...RELATED, ...LOOKUPS, ...ROLLUPS }, seed: 53 });

followRuns(seededRuns({ within: WITHIN, everything: EVERYTHING }));

followRuns({
    "filters moved to a tree": {
        queries: FILTERS,
        seed: 23,
        bursts: 16,
        reconnect: 5,
        reshape: TREE,
    },
    "filters moved to a tree in place": {
        queries: FILTERS,
        seed: 29,
        bursts: 16,
        reconnect: 5,
        reshape: TREE,
        isReshapedInPlace: true,
    },
    "a tree moved to filters in place": {
        queries: TREE,
        seed: 31,
        bursts: 16,
        reconnect: 5,
        reshape: FILTERS,
        isReshapedInPlace: true,
    },
});

followAtScale("everything at scale", {
    queries: EVERYTHING,
    seed: 31,
    bursts: 6,
    reconnect: 2,
    seedRows: 300,
    pageSize: 50,
    isReplicated: true,
});

/** The query sets of row shapes: filters, windows, trees, tallies and paths. */
const SHAPES = { filters: FILTERS, windows: WINDOWS, tree: TREE, tallies: TALLIES, paths: PATHS };

followRuns({
    ...seededRuns(SHAPES),
    ...Object.fromEntries(
        Object.entries(SHAPES).map(([name, queries]) => [
            `${name} decided in memory`,
            { queries, seed: 37, bursts: 16, reconnect: 5, audience: MEMORY_AUDIENCE },
        ]),
    ),
    "windows moved to filters": {
        queries: WINDOWS,
        seed: 29,
        bursts: 16,
        reconnect: 5,
        reshape: FILTERS,
    },
});
