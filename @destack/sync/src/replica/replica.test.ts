import { ReplicaSet } from "./set.ts";
import { FOLLOWER_REVISION } from "../test/index.ts";
import { TEST_SCOPE } from "@destack/db/test";
import { expect, refusal, test, onTestFinished, vi } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import {
    asc,
    binary,
    boolean,
    defineTable,
    eq,
    Expression,
    json,
    Key,
    TABLE,
    text,
    uniqueIndex,
    type Row,
    type Relation,
    Relations,
    type Table,
    defineDatabase,
    DatabaseError,
    type LogPosition,
} from "@destack/db";
import { Log, type DatabaseConnection, type Snapshot } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { Feed } from "../feed/feed.ts";
import { Random } from "../feed/test/random.ts";
import { canonicalize, Digest, nth, schema } from "@destack/schema";
import { Failure } from "@destack/error";
import { Replica } from "./replica.ts";
import { Prediction } from "../prediction/prediction.ts";
import { predictionTables } from "../prediction/table.ts";
import { replicaTables, replicaPosition, replicaKey } from "./table.ts";
import type { Resumption } from "./publication.ts";
import { Subject } from "../call/subject.ts";
import { SyncError } from "../error/error.ts";
import {
    asset,
    comment,
    first,
    label,
    member,
    note,
    open,
    openReplica,
    project,
    relations,
    replicate,
    tag,
    task,
    TABLES,
    START,
} from "../test/fixture.ts";
import type { Item, Query } from "../query/query.ts";
import { Dataflow } from "../dataflow/dataflow.ts";
import { Run } from "../dataflow/run.ts";
import { EVERYONE } from "../feed/audience.ts";
import type { AggregateGroup } from "../query/aggregate.ts";
import type { Page } from "../query/page.ts";
import { Scope } from "../scope/scope.ts";
import { waitAborted, type Network } from "@destack/environment";
import { testSimulation } from "@destack/test/world";

/** The lag a replica stays live within, as access sets it: 30 s. */
const LAG = 30_000;

/** The source log of the replica scenarios. */
const LOG = "01996ab0-0000-7000-8000-0000000000aa";

/** Views of a folder, one of them its default. */
const view = defineTable(
    "view",
    {
        /** The view's key. */
        id: text("id").primaryKey(),
        /** The folder the view lists. */
        scope: text("scope").notNull(),
        /** Whether the folder opens with it. */
        isDefault: boolean("is_default").notNull(),
    },
    {
        log: {},
        constraints: (table) => [
            uniqueIndex("view_default").on(table.scope).where({ isDefault: true }),
        ],
    },
);

/** Aliases of notes, each unique over every folder. */
const alias = defineTable(
    "alias",
    {
        /** The alias's key. */
        id: text("id").primaryKey(),
        /** The folder the alias lives in. */
        scope: text("scope").notNull(),
        /** The alias. */
        name: text("name").notNull(),
    },
    { log: {}, constraints: (table) => [uniqueIndex("alias_name").on(table.name)] },
);

/** The rows of a feed's page in the paging scenarios, a few to cross pages with few rows. */
const PAGE_SIZE = 4;

/** The notes of a snapshot spanning two pages. */
const SNAPSHOT_NOTES = PAGE_SIZE + 2;

/** The rows one insert writes, within every dialect's parameter limit. */
const INSERT_BATCH = 500;

/** The commits the follow cost test counts: enough for a steady cost. */
const FOLLOWED_COMMITS = 20;

/** A principal a caller-audience replica is decided for. */
const ALICE = {
    packageId: schema.identifier("package").parse("package-01996ab0-0000-7000-8000-000000000001"),
    type: "user",
    scope: Scope.universe.id,
    id: "alice",
};

/** A principal reading beside alice. */
const BOB = { ...ALICE, id: "bob" };

test("follow and promote a scope", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, replicaPosition]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(note).values([first, { ...first, id: "b", scope: "archive" }]),
    );
    await local.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "stale" }),
    );

    // follow until the replica has the renamed note, confirming each awaited position
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        notes,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    await confirmed();

    // record the replica synced, storing the scope's notes and no other table, for no reader without a subscription
    expect([
        await new ReplicaSet(local).isSynced("notes", "inbox"),
        await new ReplicaSet(local).isSynced("notes", "archive"),
        await ReplicaSet.isReplicated(local.snapshot(), "inbox", note),
        await ReplicaSet.isReplicated(local.snapshot(), "inbox", task),
        await new ReplicaSet(local).scopes(note),
        await new ReplicaSet(local).scopes(task),
        await new ReplicaSet(local).scopes(note, "inbox", undefined),
    ]).toEqual([true, false, true, false, ["inbox"], [], []]);
    await source.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")),
    );
    await source.transaction(
        async (transaction) => await transaction.delete(note).where(eq(note.id, "b")),
    );
    await confirmed();
    controller.abort();
    await simulation.wait(following);

    // retain the renamed rows and prune the rest
    expect((await local.select().from(note)).map((row) => [row.id, row.title])).toEqual([
        ["a", "Renamed"],
    ]);

    // release a row the replica's database pruned from the replica's bookkeeping
    const stored = async () =>
        (await local.select({ key: replicaKey.key }).from(replicaKey)).map((row) => row.key);
    const before = await stored();
    await local.transaction(
        async (transaction) => await new ReplicaSet(transaction).release(note, [{ id: "a" }]),
    );
    expect([before, await stored()]).toEqual([[Key.name(note, { id: "a" })], []]);

    // retain the rows once promoted
    await local.commit((transaction) => notes.promote(transaction));
    expect([
        await ReplicaSet.isReplicated(local.snapshot(), "inbox"),
        (await local.select().from(note)).map((row) => row.id),
    ]).toEqual([false, ["a"]]);
});

test("replicate a JSON value emptied", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, replicaPosition]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await source.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, labels: ["a"] }),
    );

    // follow, then empty the labels
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        notes,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    await confirmed();
    await source.transaction(
        async (transaction) =>
            await transaction.update(note).set({ labels: [] }).where(eq(note.id, "a")),
    );
    await confirmed();
    controller.abort();
    await simulation.wait(following);

    // hold the emptied labels
    expect((await local.select().from(note)).map((row) => row.labels)).toEqual([[]]);
});

test("record the watermarks of replicated writes", async () => {
    // follow a note written after a watermark
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, replicaPosition]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const watermark = { scope: "universe", log: LOG, epoch: "epoch", sequence: 4 };
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        notes,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    await confirmed();
    await source.transaction(async (transaction) => {
        await transaction.insert(note).values(first);
        transaction.log.attribute({ subject: "ada" }, [watermark]);
    });
    await confirmed();
    controller.abort();
    await simulation.wait(following);

    // record the watermark on the replica's write
    const pages = local.log.follow({ tables: [note], after: 0 }, new AbortController().signal);
    const page = await pages.next();
    const transactions = (page.done === true ? [] : page.value.changes).flatMap(
        (change) => change.transaction ?? [],
    );
    expect(await local.log.after(transactions)).toEqual([watermark]);
});

test("delete unreplicated rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // store a note and a task in the inbox
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, task, replicaPosition]);
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(task)
                .values({ id: "t1", scope: "inbox", state: "open", rank: 1, isSecret: false }),
    );
    const follow = async (replica: Replica) => {
        const controller = new AbortController();
        const following = replica.follow(
            local,
            (from, signal) => feed.subscribe(replica.queries, from.after, signal),
            controller.signal,
            { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
        );
        const signal = AbortSignal.timeout(5000);
        await new ReplicaSet(local).wait("inbox", await source.log.position(), signal);
        controller.abort();
        await simulation.wait(following);

        return [
            (await local.select().from(note)).map((row) => row.id),
            (await local.select().from(task)).map((row) => row.id),
        ];
    };

    // replicate both tables, then only the notes under the same name once another note arrived
    const both = await follow(new Replica({ name: "work", scope: "inbox", tables: [note, task] }));
    await source.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "b" }),
    );
    const notes = await follow(new Replica({ name: "work", scope: "inbox", tables: [note] }));

    // retain the task while replicated, and delete it once the reshaped replica drops tasks
    expect([both, notes]).toEqual([
        [["a"], ["t1"]],
        [["a", "b"], []],
    ]);
});

test("replicate each other's tables", async () => {
    // store the notes on one database and the projects on the other, on a clock that stands still
    const simulation = testSimulation({ seed: 1, start: 0 });
    const home = await open({ simulation });
    const other = await open({ simulation });
    await home.transaction(async (transaction) => await transaction.insert(note).values(first));
    await other.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p", scope: "inbox", name: "Launch" }),
    );

    // follow each database's table from the other, with the follower's origin, recording the pages
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const projects = new Replica({ name: "projects", scope: "inbox", tables: [project] });
    const homeFeed = new Feed(home, [note, replicaPosition]);
    const otherFeed = new Feed(other, [project, replicaPosition]);
    const received: { notes: Page[]; projects: Page[] } = { notes: [], projects: [] };
    const controller = new AbortController();
    const following = Promise.all([
        notes.follow(other, recordFrom(homeFeed, notes, received.notes), controller.signal, {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => {},
        }),
        projects.follow(
            home,
            recordFrom(otherFeed, projects, received.projects),
            controller.signal,
            { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
        ),
    ]);

    // see each other's rows
    const rows = async () => [
        (await other.select().from(note)).map((row) => row.id),
        (await home.select().from(project)).map((row) => row.id),
    ];
    await simulation.until(async () => canonicalize(await rows()) === canonicalize([["a"], ["p"]]));
    expect(await rows()).toEqual([["a"], ["p"]]);

    // write once more on each side, receiving each write as one page and every other page bare
    received.notes.length = 0;
    received.projects.length = 0;
    await home.transaction(
        async (transaction) => await transaction.insert(note).values({ ...first, id: "b" }),
    );
    await other.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "q", scope: "inbox", name: "Ship" }),
    );
    const written = [
        ["a", "b"],
        ["p", "q"],
    ];
    await simulation.until(async () => canonicalize(await rows()) === canonicalize(written));
    expect(await rows()).toEqual(written);
    controller.abort();
    await simulation.wait(following);
    expect([splitPages(received.notes), splitPages(received.projects)]).toEqual([
        { written: [["b"]], isRestBare: true },
        { written: [["q"]], isRestBare: true },
    ]);
});

test("refuse publishing back", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // replicate the inbox's notes from one database into another
    const home = await open({ simulation });
    const other = await open({ simulation });
    await home.transaction(async (transaction) => await transaction.insert(note).values(first));
    const inbox = new Replica({ name: "inbox", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const following = inbox.follow(
        other,
        followFrom(new Feed(home, [note, replicaPosition]), inbox),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(other).wait("inbox", await home.log.position(), signal);
    controller.abort();
    await simulation.wait(following);

    // publish the replica on to a third database, never back to the notes' home
    const homeOrigin = (await home.log.position()).log;
    const archive = new Replica({ name: "archive", scope: "archive", tables: [note] });
    await expect(inbox.requireAcyclic(other, "third")).resolves.toBeUndefined();
    expect(await refusal(archive.requireAcyclic(other, homeOrigin))).toEqual([
        "PRECONDITION_FAILED",
        "FOLLOW_BLOCKED",
        `cannot follow replica 'archive' of 'archive': would publish 'note' back to '${homeOrigin}', its source in replica 'inbox' of 'inbox'`,
    ]);

    // refuse publishing the notes back once the replica from their home has none of them
    await other.transaction(async (transaction) => await transaction.delete(note));
    await other.transaction(async (transaction) => await transaction.delete(replicaKey));
    expect(await refusal(archive.requireAcyclic(other, homeOrigin))).toEqual([
        "PRECONDITION_FAILED",
        "FOLLOW_BLOCKED",
        `cannot follow replica 'archive' of 'archive': would publish 'note' back to '${homeOrigin}', its source in replica 'inbox' of 'inbox'`,
    ]);
});

test("replicate several scopes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // store the inbox's and the archive's rows with their scope rows, and a note of the drafts
    const tables = [Scope.table, ...TABLES];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    const scopes = ["inbox", "archive"];
    await source.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values(
                scopes.map((scope) => ({
                    scope,
                    parent: Scope.universe.id,
                    partition: Scope.universe.id,
                    packageId: Scope.universe.packageId,
                    type: "folder",
                })),
            ),
    );
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(note)
                .values([
                    first,
                    { ...first, id: "b", scope: "archive" },
                    { ...first, id: "c", scope: "drafts" },
                ]),
    );

    // follow both scopes in one replica recorded at the universe
    const folders = new Replica({
        name: "folders",
        scope: Scope.universe.id,
        tables: [Scope.table, note],
        scopes: new Map<Table, readonly string[]>([
            [Scope.table, scopes],
            [note, scopes],
        ]),
    });
    const feed = new Feed(source, [Scope.table, note, replicaPosition]);
    const subscription = {
        ...inboxSubscription("folders"),
        scope: Scope.universe.id,
        revision: FOLLOWER_REVISION,
    };
    const controller = new AbortController();
    const following = folders.follow(
        local,
        (from, signal) => feed.subscribe(folders.queries, from.after, signal),
        controller.signal,
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => {},
            subscription,
            audience: "contained",
            direction: "pull",
        },
    );
    const head = await source.log.position();
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(local).wait("inbox", head, signal);
    await new ReplicaSet(local).wait("archive", head, signal);
    controller.abort();
    await simulation.wait(following);

    // store both scopes' notes, and find the one silent replica past the lag for each scope with its row in the replica
    await simulation.jump(simulation.clock.now() + LAG);
    const set = new ReplicaSet(local);
    const silentOf = async (included: readonly string[]) =>
        (await set.including(included)).find(
            (each) =>
                each.subscription?.publication === "notes" &&
                !set.isLive(each.name, each.scope, LAG),
        )?.scope;
    const silent = await Promise.all(
        [...scopes, "drafts", "universe"].map(async (scope) => await silentOf([scope])),
    );
    const merged = nth(await set.including(["inbox"]), 0);
    set.mark(merged, head);
    const live = await silentOf(scopes);
    expect([
        (await local.select({ id: note.id }).from(note).orderBy(asc(note.id))).map((row) => row.id),
        silent,
        live,
    ]).toEqual([
        ["a", "b"],
        [Scope.universe.id, Scope.universe.id, undefined, Scope.universe.id],
        undefined,
    ]);
});

test("promote replicated scope rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow the inbox's scope row and notes into a local replica
    const tables = [Scope.table, ...TABLES];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values({
                scope: "inbox",
                parent: Scope.universe.id,
                partition: Scope.universe.id,
                packageId: Scope.universe.packageId,
                type: "folder",
            }),
    );
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));
    const inbox = new Replica({ name: "inbox", scope: "inbox", tables: [Scope.table, note] });
    const feed = new Feed(source, [Scope.table, note, replicaPosition]);
    const controller = new AbortController();
    const following = inbox.follow(
        local,
        (from, signal) => feed.subscribe(inbox.queries, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await new ReplicaSet(local).wait(
        "inbox",
        await source.log.position(),
        AbortSignal.timeout(5000),
    );
    controller.abort();
    await simulation.wait(following);

    // read the scope row's copy record before and within the promoting transaction
    const scopeKey = {
        table: Scope.table[TABLE].sqlName,
        key: Key.name(Scope.table, { scope: "inbox" }),
    };
    const copied = async (snapshot: Pick<Snapshot, "read">) => [
        (await snapshot.read(replicaKey).findFirst({ where: scopeKey })) !== undefined,
        await ReplicaSet.isReplicated(snapshot, "inbox", Scope.table),
    ];
    const before = await copied(local.snapshot());
    const within = await local.commit(async (transaction) => {
        await inbox.promote(transaction);

        return copied(transaction.view());
    });
    expect({ before, within, after: await copied(local.snapshot()) }).toEqual({
        before: [true, true],
        within: [false, false],
        after: [false, false],
    });
});

test("keep promoted rows when another replica drops", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow the inbox's scope row and notes into a local replica through two replicas
    const tables = [Scope.table, ...TABLES];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values({
                scope: "inbox",
                parent: Scope.universe.id,
                partition: Scope.universe.id,
                packageId: Scope.universe.packageId,
                type: "folder",
            }),
    );
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));
    const moved = new Replica({ name: "moved", scope: "inbox", tables: [Scope.table, note] });
    const chain = new Replica({ name: "chain", scope: "inbox", tables: [Scope.table, note] });
    const feed = new Feed(source, [Scope.table, note, replicaPosition]);
    for (const replica of [moved, chain]) {
        const controller = new AbortController();
        const following = replica.follow(
            local,
            (from, signal) => feed.subscribe(replica.queries, from.after, signal),
            controller.signal,
            { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
        );
        await replica.wait(local, await source.log.position(), AbortSignal.timeout(5000));
        controller.abort();
        await simulation.wait(following);
    }

    // promote one replica's rows, then drop the other replica
    const keys = async () =>
        (await local.select({ name: replicaKey.name }).from(replicaKey)).map((row) => row.name);
    const before = (await keys()).toSorted();
    await local.commit((transaction) => moved.promote(transaction));
    await Replica.drop(local, chain, { isHome: () => false });

    // expect the promoted scope row and note, which no replica keys
    expect({
        before,
        after: await keys(),
        scopes: (await local.select({ scope: Scope.table.scope }).from(Scope.table)).map(
            (row) => row.scope,
        ),
        notes: (await local.select().from(note)).map((row) => [row.id, row.scope]),
    }).toEqual({
        before: ["chain", "chain", "moved", "moved"],
        after: [],
        scopes: ["inbox"],
        notes: [[first.id, first.scope]],
    });
});

test("replicate a whole database", async () => {
    // store entries of several scopes with sensitive and binary columns, an unlogged cache and a machine-bound key
    const tables = [entry, cache, machineKey, ...replicaTables];
    const simulation = testSimulation({ seed: 1, start: START });
    const environment = simulation.environment("database");
    const source = (await TestDatabase.create(tables, { environment, isMigrated: true })).database;
    const target = (
        await TestDatabase.create(tables, {
            environment,
            isMigrated: true,
            isReplica: true,
        })
    ).database;
    onTestFinished(async () => {
        await source.close();
        await target.close();
    });
    const replicated = [entry, cache, machineKey];
    const replica = new Replica({
        name: "database",
        scope: "database",
        tables: replicated,
        everywhere: new Set(replicated),
    });
    const feed = new Feed(source, [entry, machineKey, replicaPosition]);
    const data = new Uint8Array([1, 2, 3]);
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(entry)
                .values({ id: "a", scope: "inbox", title: "First", secret: "s1", data }),
    );

    // follow the logged rows while the source writes
    const controller = new AbortController();
    const following = replica.follow(
        target,
        (from, signal) => feed.subscribe(replica.queries, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(target).wait("database", await source.log.position(), signal);
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(entry)
                .values({ id: "b", scope: "archive", title: "Second", secret: "s2", data }),
    );
    await source.transaction(
        async (transaction) => await transaction.insert(cache).values({ id: "c", value: "cached" }),
    );
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(machineKey)
                .values({ id: "k", scope: "inbox", wrapped: "source:k" }),
    );
    await new ReplicaSet(target).wait("database", await source.log.position(), signal);
    controller.abort();
    await simulation.wait(following);

    // capture every column once the source stops writing
    const applied = replica.apply(
        target,
        feed.capture(replica.captured, signal, { seal: sealMoving }),
        { isHome: () => false, open: unsealMoving },
    );
    while ((await applied.next()).done !== true) {
        // apply each captured page
    }
    await target.commit((transaction) => replica.promote(transaction));

    // store exactly the source's rows with the key rewrapped for the target
    const read = async (database: typeof source) => [
        await database.select().from(entry).orderBy(asc(entry.id)),
        await database.select().from(cache),
        await database.select().from(machineKey),
    ];
    expect(await read(target)).toEqual([
        (await read(source))[0],
        [{ id: "c", value: "cached" }],
        [{ id: "k", scope: "inbox", wrapped: "target:k" }],
    ]);
    expect(await ReplicaSet.isReplicated(target.snapshot(), "database")).toBe(false);
});

test("follow in fixed statements", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    // stand the feed's clock still, so no heartbeat lands between two commits
    const feed = new Feed(source, [note, replicaPosition]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });

    // follow the inbox until the replica has its first note
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        notes,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));
    await confirmed();

    // commit notes one at a time, counting the statements each costs the replica once it arrives at the commit
    const costs: number[] = [];
    for (let index = 0; index < FOLLOWED_COMMITS; index++) {
        const before = await Recording.read(simulation.telemetry);
        await source.transaction(
            async (transaction) =>
                await transaction.insert(note).values({ ...first, id: `followed-${index}` }),
        );
        const committed = await source.log.position();
        await new ReplicaSet(local).wait(notes.scope, committed, AbortSignal.timeout(5000));
        costs.push(
            (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(local)),
        );
    }
    controller.abort();
    await simulation.wait(following);

    // spend as many statements on each commit as on the first
    const [cost] = costs;
    expect(costs).toEqual(costs.map(() => cost));
});

test("capture small spaces in one page", async () => {
    // store a space's rows in many tables, most of them empty
    const tables = SPACE_TABLES;
    const simulation = testSimulation({ seed: 1, start: START });
    const environment = simulation.environment("database");
    const source = (
        await TestDatabase.create([...tables, ...replicaTables], { environment, isMigrated: true })
    ).database;
    const target = (
        await TestDatabase.create([...tables, ...replicaTables], {
            environment,
            isMigrated: true,
            isReplica: true,
        })
    ).database;
    onTestFinished(async () => {
        await source.close();
        await target.close();
    });
    const replica = new Replica({ name: "transfer", scope: "space", tables });
    const feed = new Feed(source, [...tables, replicaPosition]);
    const signal = AbortSignal.timeout(5000);

    // capture and apply the space's rows, counting pages and statements
    const capture = async () => {
        const before = await Recording.read(simulation.telemetry);
        const pages: Page[] = [];
        const applied = replica.apply(target, feed.capture(replica.captured, signal), {
            isHome: () => false,
        });
        for await (const page of applied) {
            pages.push(page);
        }
        const staged = pages.filter((page) => !page.complete).length;

        return {
            pages: pages.map((page) => [page.reset, page.complete, page.changes.length]),
            staged,
            read: (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(source)),
            written: (await Recording.read(simulation.telemetry))
                .since(before)
                .count(TestDatabase.statements(target)),
        };
    };

    // capture a few dozen rows in a tenth of the tables as one page
    for (const table of tables.slice(0, SPACE_TABLES.length / 10)) {
        await source.transaction(
            async (transaction) => await transaction.insert(table).values(rowsOf(table, 6)),
        );
    }
    const small = await capture();

    // capture more rows than a page across two tables as two pages, the first staged
    const head = nth(tables, 0);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(head).values(rowsOf(head, INSERT_BATCH).slice(6)),
    );
    const large = await capture();

    // read each table once per page of its rows, write each table's rows once,
    //  skip key pruning on the first snapshot and buffer small runs in memory
    expect({ small, large }).toEqual({
        small: {
            pages: [[true, true, 24]],
            staged: 0,
            read: 42,
            written: target.dialect === "sqlite" ? 61 : 60,
        },
        large: {
            pages: [
                [true, false, 500],
                [false, true, 18],
            ],
            staged: 1,
            read: 43,
            written: target.dialect === "sqlite" ? 61 : 60,
        },
    });
    expect(await target.select().from(head)).toHaveLength(INSERT_BATCH);
});

test("keep unchanged positions", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [project, task, replicaPosition]);
    const projects = new Replica({ name: "work", scope: "inbox", tables: [project] });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" }),
    );

    // replicate projects, and projects with tasks
    const controller = new AbortController();
    const following = projects.follow(
        local,
        (from, signal) => feed.subscribe(projects.queries, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(local).wait("inbox", await source.log.position(), signal);
    controller.abort();
    await simulation.wait(following);
    const work = new Replica({ name: "work", scope: "inbox", tables: [project, task] });

    // keep the position for both, resuming projects from it and snapshotting projects with tasks
    const position = await source.log.position();
    const origin = (await local.log.position()).log;
    expect({
        positions: [await projects.position(local), await work.position(local)],
        resumed: [await projects.resume(local), await work.resume(local)],
    }).toEqual({
        positions: [position, position],
        resumed: [{ after: position, origin }, { origin }],
    });
});

test("reshape past deletes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [project, task, replicaPosition]);
    const work = new Replica({ name: "work", scope: "inbox", tables: [project, task] });
    const projects = new Replica({ name: "work", scope: "inbox", tables: [project] });
    await source.transaction(async (transaction) => {
        await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" });
        await transaction.insert(task).values(taskOf("p1", "open", 1));
    });

    // follow a replica's queries from its position until its first complete page, moved from other queries when asked
    const follow = async (replica: Replica, isMoved = false) => {
        const controller = new AbortController();
        const synced = Promise.withResolvers<void>();
        const following = replica.follow(
            local,
            (from, signal) => feed.subscribe(replica.queries, from.after, signal, { isMoved }),
            controller.signal,
            {
                isHome: () => false,
                network: simulation.network.of("replica"),
                synced: () => synced.resolve(),
            },
        );
        await simulation.wait(synced.promise);
        controller.abort();
        await simulation.wait(following);
    };

    // replicate projects with tasks, then projects alone, whose source deletes the tasks they leave
    await follow(work);
    await follow(projects, true);

    // keep the projects, without the left tasks, at the source's position
    expect({
        projects: await local.select({ id: project.id }).from(project),
        tasks: await local.select({ id: task.id }).from(task),
        position: await projects.position(local),
    }).toEqual({
        projects: [{ id: "p1" }],
        tasks: [],
        position: await source.log.position(),
    });
});

test("resnapshot on column changes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [project, replicaPosition]);
    const projects = new Replica({ name: "work", scope: "inbox", tables: [project] });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" }),
    );

    // replicate projects until synced
    const controller = new AbortController();
    const synced = Promise.withResolvers<void>();
    const following = projects.follow(
        local,
        (from, signal) => feed.subscribe(projects.queries, from.after, signal),
        controller.signal,
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => synced.resolve(),
        },
    );
    await simulation.wait(synced.promise);
    controller.abort();
    await simulation.wait(following);

    // read the replica again over projects with a further logged column
    const colored = defineTable(
        "project",
        {
            /** The project identity. */
            id: text("id").primaryKey(),
            /** The folder the project lives in. */
            scope: text("scope").notNull(),
            /** The name. */
            name: text("name").notNull(),
            /** The color. */
            color: text("color"),
        },
        { log: {} },
    );
    const reshaped = new Replica({ name: "work", scope: "inbox", tables: [colored] });

    // drop the position, snapshotting on resume
    const origin = (await local.log.position()).log;
    expect([await reshaped.position(local), await reshaped.resume(local)]).toEqual([
        undefined,
        { origin },
    ]);
});

test("read a position after a failed layout digest", async () => {
    // fail the first digest of the notes' layout
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    vi.spyOn(Log, "layout").mockRejectedValueOnce(new TypeError("digest failed"));
    await expect(notes.position(local)).rejects.toThrow("digest failed");

    // digest it again on the next read
    expect(await notes.position(local)).toBeUndefined();
});

test("resnapshot rekeyed rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const tables = [label, project, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({
        simulation,
        tables: defineDatabase({
            name: "replica",
            tables: replicaTables,
            replicated: [label, project],
        }),
    });
    const feed = new Feed(source, [label, project, replicaPosition]);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(label).values({ id: "l1", scope: "inbox", name: "red" }),
    );

    // replicate the labels until synced
    await syncLabels(
        new Replica({ name: "work", scope: "inbox", tables: [label] }),
        source,
        local,
        feed,
        simulation.network.of("replica"),
    );

    // replace the label under a new key, then snapshot again with the replica reshaped
    await source.transaction(
        async (transaction) => await transaction.delete(label).where(eq(label.id, "l1")),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.insert(label).values({ id: "l2", scope: "inbox", name: "red" }),
    );
    await syncLabels(
        new Replica({ name: "work", scope: "inbox", tables: [label, project] }),
        source,
        local,
        feed,
        simulation.network.of("replica"),
    );

    // retain only the replacing row
    expect(await local.select().from(label)).toEqual([{ id: "l2", scope: "inbox", name: "red" }]);
});

test("replicate swapped names", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const tables = [label, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({
        simulation,
        tables: defineDatabase({ name: "replica", tables: replicaTables, replicated: [label] }),
    });
    const feed = new Feed(source, [label, replicaPosition]);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(label).values([
                { id: "l1", scope: "inbox", name: "red" },
                { id: "l2", scope: "inbox", name: "blue" },
            ]),
    );

    // replicate the labels until synced
    const labels = new Replica({ name: "work", scope: "inbox", tables: [label] });
    await syncLabels(labels, source, local, feed, simulation.network.of("replica"));

    // swap the names through a third one, one commit each
    await source.transaction(
        async (transaction) =>
            await transaction.update(label).set({ name: "green" }).where(eq(label.id, "l1")),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.update(label).set({ name: "red" }).where(eq(label.id, "l2")),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.update(label).set({ name: "blue" }).where(eq(label.id, "l1")),
    );
    await syncLabels(labels, source, local, feed, simulation.network.of("replica"));

    // retain both rows under their swapped names
    expect(await local.select().from(label).orderBy(label.id)).toEqual([
        { id: "l1", scope: "inbox", name: "blue" },
        { id: "l2", scope: "inbox", name: "red" },
    ]);
});

test("replicate names swapped in one commit", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const tables = [label, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({
        simulation,
        tables: defineDatabase({ name: "replica", tables: replicaTables, replicated: [label] }),
    });
    const feed = new Feed(source, [label, replicaPosition]);
    const red = { id: "l1", scope: "inbox", name: "red" };
    const blue = { id: "l2", scope: "inbox", name: "blue" };
    await source.transaction(
        async (transaction) => await transaction.insert(label).values([red, blue]),
    );

    // replicate the labels until synced
    const labels = new Replica({ name: "work", scope: "inbox", tables: [label] });
    await syncLabels(labels, source, local, feed, simulation.network.of("replica"));

    // swap the names in one commit
    const swapped = [
        { ...red, name: "blue" },
        { ...blue, name: "red" },
    ];
    await source.commit((next) =>
        next.write(
            { table: label, before: red, after: nth(swapped, 0) },
            { table: label, before: blue, after: nth(swapped, 1) },
        ),
    );
    await syncLabels(labels, source, local, feed, simulation.network.of("replica"));

    // retain both rows under their swapped names
    expect({ source: await readLabels(source), local: await readLabels(local) }).toEqual({
        source: swapped,
        local: swapped,
    });
});

test("arrive through a replica", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const confirm = () =>
        new ReplicaSet(local).wait(
            "inbox",
            { log: LOG, epoch, sequence: 5 },
            AbortSignal.timeout(20),
        );

    // read no position of an unreplicated scope
    expect(await ReplicaSet.isReplicated(local.snapshot(), "inbox")).toBe(false);
    await expect(confirm()).rejects.toHaveProperty("name", "TimeoutError");

    // wait until a complete page arrives at the position
    await notes.register(local);
    expect(await ReplicaSet.isReplicated(local.snapshot(), "inbox")).toBe(true);
    await expect(confirm()).rejects.toHaveProperty("name", "TimeoutError");
    await replicate(notes, local, [
        {
            reset: true,
            complete: true,
            changes: [],
            position: { log: LOG, epoch, sequence: 5 },
        },
    ]);
    await confirm();

    // refuse an older epoch
    await replicate(notes, local, [
        {
            reset: true,
            complete: true,
            changes: [],
            position: { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000002", sequence: 1 },
        },
    ]);
    expect(await refusal(confirm())).toEqual([
        "CONFLICT",
        "EPOCH_CONFLICT",
        "cannot follow 'inbox' from the position: newer epoch",
    ]);
});

test("leave pushed replicas out of a scope's replicas", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // replicate the inbox pulled by a follower, and pushed by its publisher
    const local = await openReplica({ simulation });
    const pulled = new Replica({ name: "pulled", scope: "inbox", tables: [note] });
    const pushed = new Replica({ name: "pushed", scope: "inbox", tables: [note] });
    await pulled.register(local, {
        subscription: inboxSubscription("pulled"),
        audience: "reader",
        direction: "pull",
    });
    await pushed.register(local, {
        subscription: inboxSubscription("pushed"),
        audience: "reader",
        direction: "push",
    });

    // expect the pulled one alone, as only it moves with the inbox's log
    const including = await new ReplicaSet(local).including(["inbox"]);
    expect(including.map(({ name, scope }) => ({ name, scope }))).toEqual([
        { name: "pulled", scope: "inbox" },
    ]);
});

test("arrive through the log's replicas", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // replicate the inbox from its home's log, and another scope from another log
    const local = await openReplica({ simulation });
    const inbox = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const other = new Replica({ name: "notes", scope: "elsewhere", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    for (const [replica, log] of [
        [inbox, LOG],
        [other, "01996ab0-0000-7000-8000-0000000000bb"],
    ] as const) {
        await replica.register(local);
        await replicate(replica, local, [
            { reset: true, complete: true, changes: [], position: { log, epoch, sequence: 5 } },
        ]);
    }

    // arrive at the inbox's position with the other replica required, which follows another log
    const required = [{ name: "notes", scope: "elsewhere" }];
    const including = await new ReplicaSet(local).including(["inbox"]);
    expect([
        await new ReplicaSet(local).isAt([...including, ...required], {
            log: LOG,
            epoch,
            sequence: 5,
        }),
        await new ReplicaSet(local).isAt([...including, ...required], {
            log: LOG,
            epoch,
            sequence: 6,
        }),
    ]).toEqual([true, false]);
});

test("arrive after restore epochs", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // replicate two scopes of one log, the other one still at the epoch before a restore
    const local = await openReplica({ simulation });
    const inbox = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const other = new Replica({ name: "notes", scope: "elsewhere", tables: [note] });
    const before = "01996ab0-0000-7000-8000-000000000001";
    const restored = "01996ab0-0000-7000-8000-000000000002";
    const follow = (replica: Replica, epoch: string) =>
        replicate(replica, local, [
            {
                reset: true,
                complete: true,
                changes: [],
                position: { log: LOG, epoch, sequence: 5 },
            },
        ]);
    for (const replica of [inbox, other]) {
        await replica.register(local);
    }
    await follow(inbox, restored);
    await follow(other, before);

    // wait on the other replica behind the restore, then arrive at the position once it follows
    const required = [{ name: "notes", scope: "elsewhere" }];
    const position = { log: LOG, epoch: restored, sequence: 5 };
    const replicas = [...(await new ReplicaSet(local).including(["inbox"])), ...required];
    const behind = await new ReplicaSet(local).isAt(replicas, position);
    await follow(other, restored);
    expect([behind, await new ReplicaSet(local).isAt(replicas, position)]).toEqual([false, true]);
});

test("stage and apply a run", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const snapshot: Page[] = [
        {
            reset: true,
            complete: false,
            changes: [noteInsert("a")],
            position: { log: LOG, epoch, sequence: 3 },
        },
        {
            reset: false,
            complete: true,
            changes: [noteInsert("b")],
            position: { log: LOG, epoch, sequence: 4 },
        },
    ];
    const state = async () => [
        (await local.select({ id: note.id }).from(note).orderBy(asc(note.id))).map((row) => row.id),
        await notes.position(local),
    ];
    await local.transaction(
        async (transaction) =>
            await transaction.insert(note).values([
                { ...first, id: "b" },
                { ...first, id: "stale" },
            ]),
    );

    // retain the replica while a run is staged
    const stream = notes.apply(local, snapshot, { isHome: () => false });
    await stream.next();
    expect(await state()).toEqual([["b", "stale"], undefined]);

    // drop a broken stream's staged run, applying the next stream's snapshot alone
    await stream.return(undefined);
    await replicate(notes, local, [
        {
            reset: true,
            complete: true,
            changes: [noteInsert("c")],
            position: { log: LOG, epoch, sequence: 2 },
        },
    ]);
    expect(await state()).toEqual([["c"], { log: LOG, epoch, sequence: 2 }]);

    // apply the snapshot and prune the left out rows
    await replicate(notes, local, snapshot);
    expect(await state()).toEqual([["a", "b"], { log: LOG, epoch, sequence: 4 }]);
});

test("nest retained measures", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [project, task, replicaPosition]);
    const projects = new Replica({ name: "projects", scope: "inbox", tables: [project, task] });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values([
                { id: "p", scope: "inbox", name: "Plans" },
                { id: "q", scope: "inbox", name: "Quiet" },
            ]),
    );
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(task)
                .values([taskOf("p", "open", 1), taskOf("p", "open", 4), taskOf("p", "done", 2)]),
    );

    // count tasks per project and state
    const query: Query = {
        table: project,
        scopes: ["inbox"],
        relations,
        orderBy: { name: "asc" },
        with: {
            size: {
                aggregate: {
                    values: {
                        tasks: { function: "count" },
                        top: { function: "max", column: "rank" },
                    },
                },
            },
            states: {
                aggregate: {
                    groupBy: ["state"],
                    values: { points: { function: "sum", column: "points" } },
                },
            },
        },
    };
    const controller = new AbortController();
    const following = projects.follow(
        local,
        (from, signal) => feed.subscribe({ projects: query }, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await new ReplicaSet(local).wait(
        "inbox",
        await source.log.position(),
        AbortSignal.timeout(5000),
    );
    controller.abort();
    await simulation.wait(following);

    // nest the measures of each project and state
    const { scopes: _routes, ...unrouted } = query;
    const read = await projects.rows(local, "projects", unrouted);
    expect(
        read.map((item) => [
            item.row["name"],
            item.measures["size"],
            byGroup(item.measures["states"] ?? []),
        ]),
    ).toEqual([
        [
            "Plans",
            [{ group: {}, values: { tasks: 3, top: 4 } }],
            [
                { group: { state: "done" }, values: { points: 4 } },
                { group: { state: "open" }, values: { points: 10 } },
            ],
        ],
        ["Quiet", [{ group: {}, values: { tasks: 0, top: null } }], []],
    ]);
});

test("page rows with retained measures in the database's order", async () => {
    // replicate titles that tie, are missing or order apart by code point, two of them commented
    const { local, tasks } = await replicateTasks();

    // page the open tasks ordered by the database, and by memory through a condition on the count
    const orders: readonly NonNullable<Query["orderBy"]>[] = [
        { title: "asc" },
        { title: "desc" },
        { points: "desc", title: "asc" },
    ];
    const pages = [];
    for (const orderBy of orders) {
        const state = { state: "open" };
        pages.push([
            await pageTasks(local, tasks, { ...REPLIES, where: state, orderBy }),
            await pageTasks(local, tasks, {
                ...REPLIES,
                where: { ...state, replies: { gte: 0 } },
                orderBy,
            }),
        ]);
    }

    // select the same tasks and counts in both ways
    const ascending = ["c", "d", "e:2", "f", "g", "h", "i", "j:1", "a", "b"];
    const descending = ["j:1", "i", "h", "g", "e:2", "f", "d", "c", "a", "b"];
    const pointed = ["c", "f", "i", "e:2", "h", "b", "d", "g", "a", "j:1"];
    expect(pages).toEqual([
        [ascending, ascending],
        [descending, descending],
        [pointed, pointed],
    ]);
});

test("read each row with retained measures once", async () => {
    // page the open tasks, counting the tasks the database returns
    const { local, tasks, simulation } = await replicateTasks();
    const before = await Recording.read(simulation.telemetry);
    const query = { ...REPLIES, where: { state: "open" }, orderBy: { title: "asc" } } as const;
    const read = await pageTasks(local, tasks, query);
    const recorded = (await Recording.read(simulation.telemetry)).since(before);

    // read no task a page leaves out
    expect([read.length, recorded.rows()]).toEqual([
        10,
        {
            "rows{SELECT:destack__sync__replica_result}": 2,
            "rows{SELECT:destack__sync__task}": 10,
            "rows{SELECT}": 12,
        },
    ]);
});

test("page rows with retained measures as of the first page", async () => {
    // read the first page of the open tasks by title
    const { local, tasks } = await replicateTasks();
    const query = { ...REPLIES, where: { state: "open" }, orderBy: { title: "asc" } } as const;
    const dataflow = taskflow(local, tasks, query);
    const run = new Run(local, await local.log.position(), EVERYONE);
    dataflow.forget(run.position);
    const batches = await dataflow.hydrate(run);
    await batches.next();

    // move a read task to the end and an unread one to the start, close one and add one
    await local.transaction(async (transaction) => {
        await transaction.update(task).set({ title: null }).where(eq(task.id, "c"));
        await transaction.update(task).set({ title: "" }).where(eq(task.id, "h"));
        await transaction.update(task).set({ state: "done" }).where(eq(task.id, "g"));
        await transaction.insert(task).values({ ...TITLED, id: "l", title: "apple" });
    });

    // select each task once, as it was at the first page
    while ((await batches.next()).done !== true) {
        // read every page
    }
    expect(repliesOf(await dataflow.read("tasks"))).toEqual([
        "c",
        "d",
        "e:2",
        "f",
        "g",
        "h",
        "i",
        "j:1",
        "a",
        "b",
    ]);
});

test("read rows with retained measures apart from rows with their own", async () => {
    // read the open tasks with the replica's counts
    const { local, tasks } = await replicateTasks();
    const query = { ...REPLIES, where: { state: "open" }, orderBy: { title: "asc" } } as const;
    const run = await Run.latest(local, EVERYONE);
    const retained = taskflow(local, tasks, query);
    await retained.load(run);

    // read them through the same run with counts of the comments the replica has, which are none
    const counted = new Dataflow(
        { tasks: query },
        {
            audience: EVERYONE,
            database: local,
            changesThrough: Dataflow.changesThrough(local),
            isMaterialized: true,
            pageSize: PAGE_SIZE,
        },
    );
    await counted.load(run);

    expect([
        repliesOf(await retained.read("tasks")),
        repliesOf(await counted.read("tasks")),
    ]).toEqual([
        ["c", "d", "e:2", "f", "g", "h", "i", "j:1", "a", "b"],
        ["c", "d", "e", "f", "g", "h", "i", "j", "a", "b"],
    ]);
});

test("replicate binary columns", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow an asset with binary content and a secret outside the log
    const source = await open({ simulation, tables: [asset, ...replicaTables] });
    const local = await openReplica({ simulation, tables: [asset, ...replicaTables] });
    const feed = new Feed(source, [asset, replicaPosition]);
    const assets = new Replica({ name: "assets", scope: "inbox", tables: [asset] });
    await source.transaction(
        async (transaction) =>
            await transaction
                .insert(asset)
                .values({ id: "a", scope: "inbox", content: new Uint8Array([1]), secret: "key" }),
    );
    const controller = new AbortController();
    const following = assets.follow(
        local,
        (from, signal) => feed.subscribe(assets.queries, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(local).wait("inbox", await source.log.position(), signal);
    controller.abort();
    await simulation.wait(following);

    // store the row with its content and without its secret
    expect(await local.select().from(asset)).toEqual([
        { id: "a", scope: "inbox", content: new Uint8Array([1]), secret: null },
    ]);
});

test("resume an ended stream", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, replicaPosition]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));

    // end the first two streams after their first completed run, like a lapsed caller
    const requested: (LogPosition | undefined)[] = [];
    const controller = new AbortController();
    let syncs = 0;
    const following = notes.follow(
        local,
        async function* ({ after }, signal) {
            requested.push(after);
            const isEnding = requested.length <= 2;
            for await (const page of feed.subscribe(notes.queries, after, signal)) {
                yield page;
                if (isEnding && page.complete) {
                    return;
                }
            }
        },
        controller.signal,
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => {
                syncs += 1;
            },
        },
    );

    // follow a change through the third stream
    await simulation.until(() => requested.length === 3);
    const snapshot = await source.log.position();
    await source.transaction(
        async (transaction) =>
            await transaction.update(note).set({ title: "Renamed" }).where(eq(note.id, "a")),
    );
    const signal = AbortSignal.timeout(5000);
    await new ReplicaSet(local).wait("inbox", await source.log.position(), signal);
    controller.abort();
    await simulation.wait(following);

    // resume from the snapshot's position, store the renamed note, and report synced at the first stream's complete page only
    expect({
        requested,
        notes: (await local.select().from(note)).map((row) => [row.id, row.title]),
        syncs,
    }).toEqual({ requested: [undefined, snapshot, snapshot], notes: [["a", "Renamed"]], syncs: 1 });
});

test("fail on failed sources", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const signal = new AbortController().signal;

    // report a failure within a run and an empty stream
    const failing = notes.follow(
        local,
        async function* () {
            yield {
                reset: true,
                complete: false,
                changes: [],
                position: {
                    log: LOG,
                    epoch: "01996ab0-0000-7000-8000-000000000001",
                    sequence: 1,
                },
            };
            throw new Error("source failed");
        },
        signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await expect(failing).rejects.toThrow(new Error("source failed"));
    const empty = notes.follow(
        local,
        async function* () {
            yield* [];
        },
        signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    expect(await refusal(empty)).toEqual([
        "BAD_GATEWAY",
        "SOURCE_UNREACHABLE",
        "could not read a page from the source of 'inbox' before the stream ended",
    ]);
});

test("back off lapsed credentials", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 1 };

    // refuse the first stream's credential before any page, then answer a snapshot and stop
    const requests: number[] = [];
    const following = notes.follow(
        local,
        async function* () {
            requests.push(simulation.clock.now());
            if (requests.length === 1) {
                throw SyncError.of(
                    "CREDENTIAL_UNAUTHENTICATED",
                    "authentication required: the caller's credential lapsed",
                );
            }
            yield { reset: true, complete: true, changes: [noteInsert("n1")], position };
            await simulation.clock.sleep(5000);
            controller.abort();
        },
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await simulation.until(() => controller.signal.aborted);
    await simulation.wait(following);

    // request again a second later, at the policy's first interval
    expect([
        requests,
        (await local.select({ id: note.id }).from(note)).map((row) => row.id),
    ]).toEqual([[1000, 2000], ["n1"]]);
});

test.for([
    ["FOLLOWER_UNAUTHENTICATED", "authentication required: missing standing key"],
    ["MESSAGE_INVALID", "message is invalid: 1048577 bytes are too long"],
] as const)("wait out a refusal: %s", async ([reason, message]) => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 1 };

    // refuse the follower twice, then answer a snapshot and stop
    const requests: number[] = [];
    const following = notes.follow(
        local,
        async function* () {
            requests.push(simulation.clock.now());
            if (requests.length <= 2) {
                throw SyncError.of(reason, message);
            }
            yield { reset: true, complete: true, changes: [noteInsert("n1")], position };
            await simulation.clock.sleep(5000);
            controller.abort();
        },
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await simulation.until(() => controller.signal.aborted);
    await simulation.wait(following);

    // log the refusal with its reason, then the restore
    const logs = simulation.telemetry.logs.map((record) => [
        record.eventName,
        record.attributes["destack.replica.name"],
        record.attributes["destack.error.reason"],
    ]);
    expect([
        requests,
        (await local.select({ id: note.id }).from(note)).map((row) => row.id),
        logs,
    ]).toEqual([
        [1000, 2000, 4000],
        ["n1"],
        [
            ["destack.replica.followed", "notes", undefined],
            ["destack.replica.refused", "notes", reason],
            ["destack.replica.synced", "notes", undefined],
            ["destack.replica.restored", "notes", undefined],
            ["destack.replica.unfollowed", "notes", undefined],
        ],
    ]);
});

test("retry a lost or unavailable source", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 1 };

    // lose the source, have it cancel as it stops, answer that it syncs, then answer a snapshot
    const requests: number[] = [];
    const following = notes.follow(
        local,
        async function* () {
            requests.push(simulation.clock.now());
            if (requests.length === 1) {
                throw SyncError.of(
                    "CONNECTION_UNAVAILABLE",
                    "connection is unavailable: the socket closed with '1006'",
                );
            } else if (requests.length === 2) {
                throw Failure.error(
                    Failure.http("CLIENT_CLOSED_REQUEST", "the connection was closed"),
                );
            } else if (requests.length === 3) {
                throw SyncError.of(
                    "REPLICA_UNAVAILABLE",
                    "replica 'notes' of 'inbox' is unavailable: still syncing",
                );
            }
            yield { reset: true, complete: true, changes: [noteInsert("n1")], position };
            await simulation.clock.sleep(5000);
            controller.abort();
        },
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await simulation.until(() => controller.signal.aborted);
    await simulation.wait(following);

    // log the first loss and the restore
    const logs = simulation.telemetry.logs.map((record) => [
        record.eventName,
        record.attributes["destack.replica.name"],
        record.attributes["error.message"],
    ]);
    expect([
        requests.length,
        (await local.select({ id: note.id }).from(note)).map((row) => row.id),
        logs,
    ]).toEqual([
        4,
        ["n1"],
        [
            ["destack.replica.followed", "notes", undefined],
            [
                "destack.replica.lost",
                "notes",
                "connection is unavailable: the socket closed with '1006'",
            ],
            ["destack.replica.synced", "notes", undefined],
            ["destack.replica.restored", "notes", undefined],
            ["destack.replica.unfollowed", "notes", undefined],
        ],
    ]);
});

test("back off brief streams", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 1 };

    // drop each stream after one page, as a draining server does
    const requests: number[] = [];
    const following = notes.follow(
        local,
        async function* () {
            requests.push(simulation.clock.now());
            if (requests.length === 1) {
                yield { reset: true, complete: true, changes: [noteInsert("n1")], position };
            } else {
                yield { reset: false, complete: true, changes: [], position };
            }
            if (requests.length === 50) {
                controller.abort();
            }
            throw SyncError.of(
                "CONNECTION_UNAVAILABLE",
                "connection is unavailable: the socket closed with '1012'",
                { retryAfter: 0 },
            );
        },
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await simulation.until(() => controller.signal.aborted);
    await simulation.wait(following);

    // expect jittered waits below 1, 2, 4, then 5 s
    const waits = requests.slice(1).map((at, index) => at - nth(requests, index));
    expect(waits.slice(0, 6)).toEqual([367, 96, 672, 3141, 2579, 578]);
});

test("fail after five lapses", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });

    // refuse every stream's credential before any page
    const requests: number[] = [];
    let isSettled = false;
    const following = notes
        .follow(
            local,
            () => ({
                [Symbol.asyncIterator]: () => ({
                    next: () => {
                        requests.push(simulation.clock.now());

                        return Promise.reject(
                            SyncError.of(
                                "CREDENTIAL_UNAUTHENTICATED",
                                "authentication required: the caller's credential lapsed",
                            ),
                        );
                    },
                }),
            }),
            new AbortController().signal,
            { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
        )
        .finally(() => {
            isSettled = true;
        });
    const refused = refusal(following);
    await simulation.until(() => isSettled);

    // try five times, doubling the wait from a second, then refuse the follow
    expect([requests, await refused]).toEqual([
        [1000, 2000, 4000, 8000, 16000],
        [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: the source of 'inbox' lapsed fresh credentials before any page after 5 attempts",
        ],
    ]);
});

test("finish a snapshot past drain", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [note, replicaPosition], {
        pageSize: PAGE_SIZE,
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const ids = Array.from({ length: SNAPSHOT_NOTES }, (_, index) => `n${index}`);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(note).values(ids.map((id) => ({ ...first, id }))),
    );

    // drain the first stream at its first page as at a lapse, and end the second after one page
    const requested: (LogPosition | undefined)[] = [];
    const received: (readonly [number, boolean, boolean, number])[] = [];
    const controller = new AbortController();
    const following = notes.follow(
        local,
        async function* ({ after }, signal) {
            requested.push(after);
            const stream = requested.length;
            const drain = new AbortController();
            for await (const page of feed.subscribe(notes.queries, after, signal, {
                drain: drain.signal,
            })) {
                received.push([stream, page.reset, page.complete, page.changes.length]);
                if (stream === 1) {
                    drain.abort();
                }
                yield page;
                if (stream === 2) {
                    return;
                }
            }
        },
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    const position = await source.log.position();
    await simulation.until(() => requested.length === 3);
    controller.abort();
    await simulation.wait(following);

    // complete the snapshot and resume twice from its position
    expect({
        requested,
        received: received.slice(0, 2),
        notes: (await local.select().from(note)).length,
    }).toEqual({
        requested: [undefined, position, position],
        received: [
            [1, true, false, PAGE_SIZE],
            [1, false, true, SNAPSHOT_NOTES - PAGE_SIZE],
        ],
        notes: SNAPSHOT_NOTES,
    });
});

test("match rows by audience", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const snapshot = (sequence: number, ids: readonly string[]): Page[] => [
        {
            reset: true,
            complete: true,
            changes: ids.map((id) => noteInsert(id)),
            position: { log: LOG, epoch, sequence },
        },
    ];
    const stored = async () =>
        (await local.select({ id: note.id }).from(note).orderBy(asc(note.id))).map((row) => row.id);

    // include a shared row in a replica for the target's readers and one for alice, and another row in a contained one
    const left = new Replica({ name: "left", scope: "inbox", tables: [note] });
    const right = new Replica({ name: "right", scope: "inbox", tables: [note] });
    const chain = new Replica({ name: "chain", scope: "inbox", tables: [note] });
    const subject = ALICE;
    await left.register(local, {
        subscription: inboxSubscription("left"),
        audience: "reader",
        direction: "pull",
    });
    await right.register(local, {
        subscription: { ...inboxSubscription("right"), subject },
        audience: "caller",
        direction: "pull",
    });
    await chain.register(local, {
        subscription: inboxSubscription("chain"),
        audience: "contained",
        direction: "pull",
    });
    await replicate(left, local, snapshot(1, ["a", "shared"]));
    await replicate(right, local, snapshot(1, ["shared", "z"]));
    await replicate(chain, local, snapshot(1, ["contained"]));

    // match the rows the target's readers see, alice those decided for her in every target, and other scopes' readers none
    const included = async (target: string, reader: Subject | undefined) =>
        (
            await local
                .select({ id: note.id })
                .from(note)
                .where(ReplicaSet.includes(note, target, reader))
                .orderBy(asc(note.id))
        ).map((row) => row.id);
    expect([
        await included("reader", undefined),
        await included("reader", BOB),
        await included("reader", ALICE),
        await included("other", ALICE),
        await included("other", BOB),
    ]).toEqual([["a", "shared"], ["a", "shared"], ["a", "shared", "z"], ["shared", "z"], []]);

    // retain the shared row while one replica still includes it, and delete it after
    await replicate(left, local, snapshot(2, ["a"]));
    const before = await stored();
    await replicate(right, local, snapshot(2, ["z"]));
    expect([before, await stored()]).toEqual([
        ["a", "contained", "shared", "z"],
        ["a", "contained", "z"],
    ]);
});

test("record the replicas the source reads in", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const replica = new Replica({ name: "inbox", scope: "inbox", tables: [note] });
    const page = (sequence: number, replicas?: Page["replicas"]): Page[] => [
        {
            reset: sequence === 1,
            complete: true,
            changes: [],
            position: { log: LOG, epoch, sequence },
            ...(replicas === undefined ? {} : { replicas }),
        },
    ];
    const office = { scope: "office", tables: ["note"] };
    const shop = { scope: "shop", tables: ["note"] };

    // record none before the source sends them, then each set it sends, keeping it while unsent
    const before = await replica.replicas(local);
    await replicate(replica, local, page(1, [office, shop]));
    const sent = await replica.replicas(local);
    await replicate(replica, local, page(2, [shop]));
    const narrowed = await replica.replicas(local);
    await replicate(replica, local, page(3));
    expect([before, sent, narrowed, await replica.replicas(local)]).toEqual([
        [],
        [office, shop],
        [shop],
        [shop],
    ]);
});

test("apply concurrent deliveries", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // include one row in two replicas of the inbox, both applying their snapshots at once
    const local = await openReplica({ simulation, tables: TABLES });
    const page: Page = {
        reset: true,
        complete: true,
        changes: [noteInsert("shared")],
        position: { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 1 },
    };
    const left = new Replica({ name: "left", scope: "inbox", tables: [note] });
    const right = new Replica({ name: "right", scope: "inbox", tables: [note] });
    for (const each of [left, right]) {
        await each.register(local, {
            subscription: inboxSubscription(each.name),
            audience: "contained",
            direction: "pull",
        });
    }
    await Promise.all([replicate(left, local, [page]), replicate(right, local, [page])]);

    // keep one row, a copy record per replica, and no lost race
    const keys = await local
        .select({ name: replicaKey.name })
        .from(replicaKey)
        .where(eq(replicaKey.table, note[TABLE].sqlName))
        .orderBy(asc(replicaKey.name));
    expect({
        notes: (await local.select({ id: note.id }).from(note)).map((row) => row.id),
        copies: keys.map((row) => row.name),
        lostRaces: (await Recording.read(simulation.telemetry)).count({
            name: "destack.transaction.retries",
            attributes: { "db.namespace": local.state.name },
        }),
    }).toEqual({ notes: ["shared"], copies: ["left", "right"], lostRaces: 0 });
});

test("replace a moved unique row", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // include one label in two replicas, both from one snapshot
    const local = await openReplica({ simulation, tables: [label, ...replicaTables] });
    const left = new Replica({ name: "left", scope: "inbox", tables: [label] });
    const right = new Replica({ name: "right", scope: "inbox", tables: [label] });
    for (const each of [left, right]) {
        await each.register(local, {
            subscription: inboxSubscription(each.name),
            audience: "contained",
            direction: "pull",
        });
        await replicate(each, local, [
            {
                reset: true,
                complete: true,
                changes: [labelChange("insert", "l1")],
                position: inboxPosition(1),
            },
        ]);
    }

    // apply one commit to the left replica deleting the label and inserting its name under a new key
    await replicate(left, local, [
        {
            reset: false,
            complete: true,
            changes: [labelChange("delete", "l1"), labelChange("insert", "l2")],
            position: inboxPosition(2),
        },
    ]);

    // keep the new key alone, the stale row gone with every replica's record of it
    const keys = await local
        .select({ name: replicaKey.name, key: replicaKey.key })
        .from(replicaKey)
        .where(eq(replicaKey.table, label[TABLE].sqlName));
    expect({
        labels: (await local.select({ id: label.id }).from(label)).map((row) => row.id),
        keys: keys.map((row) => `${row.name} ${row.key}`),
    }).toEqual({ labels: ["l2"], keys: [`left ${Key.name(label, { id: "l2" })}`] });
});

test("move a unique value under a condition between two rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // follow a folder whose first of two views is its default
    const local = await openReplica({ simulation, tables: [view, ...replicaTables] });
    const views = new Replica({ name: "views", scope: "inbox", tables: [view] });
    await views.register(local, {
        subscription: inboxSubscription(views.name),
        audience: "contained",
        direction: "pull",
    });
    await replicate(views, local, [
        {
            reset: true,
            complete: true,
            changes: [viewChange("insert", "v1", true), viewChange("insert", "v2", false)],
            position: inboxPosition(1),
        },
    ]);

    // make the second view the default, the page writing it before the first gives the place up
    await replicate(views, local, [
        {
            reset: false,
            complete: true,
            changes: [viewChange("update", "v2", true), viewChange("update", "v1", false)],
            position: inboxPosition(2),
        },
    ]);
    expect(
        await local
            .select({ id: view.id, isDefault: view.isDefault })
            .from(view)
            .orderBy(asc(view.id)),
    ).toEqual([
        { id: "v1", isDefault: false },
        { id: "v2", isDefault: true },
    ]);
});

test("replace a moved unique row keyed by a composite", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // include one member in a replica
    const local = await openReplica({ simulation, tables: [member, ...replicaTables] });
    const members = new Replica({ name: "members", scope: "inbox", tables: [member] });
    await members.register(local, {
        subscription: inboxSubscription(members.name),
        audience: "contained",
        direction: "pull",
    });
    await replicate(members, local, [
        {
            reset: true,
            complete: true,
            changes: [memberChange("insert", "m1")],
            position: inboxPosition(1),
        },
    ]);

    // apply one commit deleting the member and inserting its subject under a new key
    await replicate(members, local, [
        {
            reset: false,
            complete: true,
            changes: [memberChange("delete", "m1"), memberChange("insert", "m2")],
            position: inboxPosition(2),
        },
    ]);
    expect((await local.select({ id: member.id }).from(member)).map((row) => row.id)).toEqual([
        "m2",
    ]);
});

test("drop a replica's rows", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation, tables: TABLES });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const snapshot = (ids: readonly string[]): Page[] => [
        {
            reset: true,
            complete: true,
            changes: ids.map((id) => noteInsert(id)),
            position: { log: LOG, epoch, sequence: 1 },
        },
    ];
    // store a shared row in two replicas
    const left = new Replica({ name: "left", scope: "inbox", tables: [note] });
    const right = new Replica({ name: "right", scope: "inbox", tables: [note] });
    await left.register(local, {
        subscription: inboxSubscription("left"),
        audience: "contained",
        direction: "pull",
    });
    await right.register(local, {
        subscription: inboxSubscription("right"),
        audience: "contained",
        direction: "pull",
    });
    await replicate(left, local, snapshot(["a", "shared"]));
    await replicate(right, local, snapshot(["shared", "z"]));

    // drop the left replica and retain the right replica's rows and record
    await Replica.drop(local, left, { isHome: () => false });
    expect([
        (await local.select({ id: note.id }).from(note).orderBy(asc(note.id))).map((row) => row.id),
        await ReplicaSet.subscriptions(local.snapshot(), "pull"),
    ]).toEqual([["shared", "z"], [inboxSubscription("right")]]);
});

test("replicate nested scopes", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const feed = new Feed(source, [project, task, tag, replicaPosition]);
    const work = new Replica({
        name: "work",
        scope: "inbox",
        tables: [project, task, tag],
        within: new Map([[tag, [project, task]]]),
    });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values([
                { id: "p1", scope: "inbox", name: "Plan" },
                { id: "p2", scope: "archive", name: "Old" },
            ]),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.insert(tag).values([
                { id: "g1", scope: "p1", name: "urgent" },
                { id: "g2", scope: "p2", name: "done" },
                { id: "g3", scope: "inbox", name: "loose" },
                { id: "g6", scope: "t1", name: "own" },
            ]),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.insert(task).values({
                id: "t1",
                scope: "inbox",
                state: "open",
                rank: 1,
                isSecret: false,
            }),
    );
    const signal = AbortSignal.timeout(5000);
    const tags = async () => {
        await new ReplicaSet(local).wait("inbox", await source.log.position(), signal);

        return (await local.select().from(tag).orderBy(asc(tag.id))).map((row) => [
            row.id,
            row.scope,
        ]);
    };

    // replicate the tags only in the scopes of the replicated project and task
    const controller = new AbortController();
    const following = work.follow(
        local,
        (from, stream) => feed.subscribe(work.queries, from.after, stream),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    expect(await tags()).toEqual([
        ["g1", "p1"],
        ["g6", "t1"],
    ]);

    // add a tag entering a replicated project's scope, and the tags of a project entering the replica
    await source.transaction(
        async (transaction) =>
            await transaction.insert(tag).values({ id: "g4", scope: "p1", name: "later" }),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.update(project).set({ scope: "inbox" }).where(eq(project.id, "p2")),
    );
    expect(await tags()).toEqual([
        ["g1", "p1"],
        ["g2", "p2"],
        ["g4", "p1"],
        ["g6", "t1"],
    ]);

    // take a project's tags out with it
    await source.transaction(
        async (transaction) => await transaction.delete(project).where(eq(project.id, "p1")),
    );
    expect(await tags()).toEqual([
        ["g2", "p2"],
        ["g6", "t1"],
    ]);
    controller.abort();
    await simulation.wait(following);

    // take out the tags a later snapshot leaves out
    await source.transaction(
        async (transaction) => await transaction.delete(tag).where(eq(tag.id, "g2")),
    );
    await source.transaction(
        async (transaction) =>
            await transaction.insert(tag).values({ id: "g5", scope: "p2", name: "retained" }),
    );
    const again = new AbortController();
    const snapshotting = work.follow(
        local,
        (_from, stream) => feed.subscribe(work.queries, undefined, stream),
        again.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    expect(await tags()).toEqual([
        ["g5", "p2"],
        ["g6", "t1"],
    ]);
    again.abort();
    await snapshotting;
});

test("retain shown columns", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const snapshot = (sequence: number, subtitle: string | null, concealed: string[]): Page[] => [
        {
            reset: true,
            complete: true,
            changes: [
                {
                    table: note[TABLE].sqlName,
                    operation: "insert" as const,
                    row: note[TABLE].encode({ ...first, subtitle }),
                    ...(concealed.length === 0 ? {} : { concealed }),
                },
            ],
            position: { log: LOG, epoch, sequence },
        },
    ];
    const empty = (sequence: number): Page[] => [
        { reset: true, complete: true, changes: [], position: { log: LOG, epoch, sequence } },
    ];
    const subtitle = async () =>
        (await local.select({ subtitle: note.subtitle }).from(note)).map((row) => row.subtitle);
    const shown = new Replica({ name: "open", scope: "inbox", tables: [note] });
    const closed = new Replica({ name: "closed", scope: "inbox", tables: [note] });

    // show the subtitle through one replica, and retain it as the other hides it
    const stored = [];
    await replicate(closed, local, snapshot(1, null, ["subtitle"]));
    stored.push(await subtitle());
    await replicate(shown, local, snapshot(1, "Plan", []));
    stored.push(await subtitle());
    await replicate(closed, local, snapshot(2, null, ["subtitle"]));
    stored.push(await subtitle());

    // clear the subtitle once the replica showing it leaves the row to the one hiding it
    await replicate(shown, local, empty(2));
    stored.push(await subtitle());
    expect(stored).toEqual([[null], ["Plan"], ["Plan"], [null]]);
});

/** An entry of any scope with sensitive and binary columns, which its log leaves out. */
const entry = defineTable(
    "entry",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        secret: text("secret").sensitive(),
        data: binary("data"),
    },
    { log: {} },
);

/** The tables of a space a capture reads, as many as a stack's space stores. */
const SPACE_TABLES: readonly Table[] = Array.from({ length: 40 }, (_, index) =>
    defineTable(
        `space_${index}`,
        {
            id: text("id").primaryKey(),
            scope: text("scope").notNull(),
            title: text("title").notNull(),
        },
        { log: {} },
    ),
);

/** An unlogged cache, which only a capture replicates. */
const cache = defineTable("cache", {
    id: text("id").primaryKey(),
    value: text("value").notNull(),
});

/** A key wrapped under the root key of the machine that stores it. */
const machineKey = defineTable(
    "machine_key",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        wrapped: text("wrapped").notNull(),
    },
    { log: {} },
);

/** Build some rows of a space's table. */
function rowsOf(table: Table, count: number) {
    return Array.from({ length: count }, (_, index) => ({
        id: `${table[TABLE].sqlName}-${index}`,
        scope: "space",
        title: "Row",
    }));
}

/** Rewrap a machine key row's wrapped value from one machine to another. */
function rewrapped(table: Table, row: Row, from: string, to: string): Row {
    // leave rows of other tables
    if (table !== machineKey) {
        return row;
    }

    // replace the machine prefix of the wrapped value
    const wrapped = row["wrapped"];
    if (typeof wrapped !== "string") {
        throw new TypeError("a machine key row has no wrapped value");
    }

    return { ...row, wrapped: wrapped.replace(from, to) };
}

/** Seal a captured row for the move, rewrapping its key from the source. */
async function sealMoving(table: Table, row: Row): Promise<Row> {
    return rewrapped(table, row, "source:", "moving:");
}

/** Open a moving row at the target, rewrapping its key for the target. */
async function unsealMoving(table: Table, row: Row): Promise<Row> {
    return rewrapped(table, row, "moving:", "target:");
}

/** Build the change inserting a note. */
function noteInsert(id: string) {
    return {
        table: note[TABLE].sqlName,
        operation: "insert" as const,
        row: note[TABLE].encode({ ...first, id }),
    };
}

/** Build a change of the red label of the inbox under a key. */
function labelChange(operation: "insert" | "delete", id: string) {
    return {
        table: label[TABLE].sqlName,
        operation,
        row: label[TABLE].encode({ id, scope: "inbox", name: "red" }),
    };
}

/** Build a change of a view of the inbox, its default or another. */
function viewChange(operation: "insert" | "update", id: string, isDefault: boolean) {
    return {
        table: view[TABLE].sqlName,
        operation,
        row: view[TABLE].encode({ id, scope: "inbox", isDefault }),
    };
}

/** Build a change of a member of the inbox, with one subject for every key. */
function memberChange(operation: "insert" | "delete", id: string) {
    return {
        table: member[TABLE].sqlName,
        operation,
        row: member[TABLE].encode({
            id,
            scope: "inbox",
            memberPackageId: "package-01996ab0-0000-7000-8000-000000000001",
            memberType: "user",
            memberScope: "universe",
            memberId: "ada",
            memberRelation: null,
        }),
    };
}

/** Build a position of the test log at a sequence. */
function inboxPosition(sequence: number) {
    return { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence };
}

/** Build the subscription a named replica of the inbox follows. */
function inboxSubscription(name: string) {
    return { name, publication: "notes", scope: "inbox", target: "reader", parameters: {} };
}

/** Build a task of a project in a state. */
function taskOf(projectId: string, state: "open" | "doing" | "done", rank: number) {
    return {
        id: `${projectId}-${state}-${rank}`,
        scope: "inbox",
        projectId,
        state,
        rank,
        points: rank * 2,
        title: null,
        isSecret: false,
    };
}

/** An open task whose title a test gives. */
const TITLED = { ...taskOf("p", "open", 1), points: null };

/** The titles of the replicated tasks, `a` first: missing, empty, tied, apart by code point. */
const TITLES = [
    null,
    null,
    "",
    "Zebra",
    "apple",
    "apple",
    "\u00C4pfel",
    "\u00E4pfel",
    "\uFB01n",
    "\u{1F600}",
];

/** The inbox's tasks with their count of comments. */
const REPLIES = {
    table: task,
    scopes: ["inbox"],
    relations,
    extras: { replies: Expression.rollup("count", "comments") },
} satisfies Query;

/** Replicate titled tasks and a closed one, with two comments on one task and one on another. */
async function replicateTasks() {
    // write the tasks with points that repeat, and their comments
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    await source.transaction(async (transaction) => {
        await transaction.insert(task).values([
            ...TITLES.map((title, index) => ({
                ...TITLED,
                id: "abcdefghij".charAt(index),
                title,
                points: index === 9 ? null : index % 3,
            })),
            { ...TITLED, id: "k", title: "apple", state: "done" },
        ]);
        await transaction.insert(comment).values(
            ["e", "e", "j"].map((taskId, position) => ({
                id: `comment-${position}`,
                scope: "inbox",
                taskId,
                position,
            })),
        );
    });

    // follow them until the replica has them
    const feed = new Feed(source, [task, comment, replicaPosition]);
    const tasks = new Replica({ name: "tasks", scope: "inbox", tables: [task] });
    const controller = new AbortController();
    const following = tasks.follow(
        local,
        (from, signal) => feed.subscribe({ tasks: REPLIES }, from.after, signal),
        controller.signal,
        { isHome: () => false, network: simulation.network.of("replica"), synced: () => {} },
    );
    await new ReplicaSet(local).wait(
        "inbox",
        await source.log.position(),
        AbortSignal.timeout(5000),
    );
    controller.abort();
    await simulation.wait(following);

    return { local, tasks, simulation };
}

/** Evaluate a query of tasks over a replica, a few rows a page. */
function taskflow(local: DatabaseConnection, tasks: Replica, query: Query): Dataflow {
    return new Dataflow(
        { tasks: query },
        {
            audience: EVERYONE,
            database: local,
            upstream: tasks.upstream(local, undefined),
            changesThrough: Dataflow.changesThrough(local),
            isMaterialized: true,
            pageSize: PAGE_SIZE,
        },
    );
}

/** Read a query of tasks over a replica to its last page. */
async function pageTasks(local: DatabaseConnection, tasks: Replica, query: Query) {
    const dataflow = taskflow(local, tasks, query);
    await dataflow.load(await Run.latest(local, EVERYONE));

    return repliesOf(await dataflow.read("tasks"));
}

/** Write each task's id, with its count of comments if any. */
function repliesOf(items: readonly Item[]): string[] {
    return items.map(({ row }) => {
        const id = schema.string().parse(row["id"]);
        const replies = schema.number().parse(row["replies"]);

        return replies === 0 ? id : `${id}:${replies}`;
    });
}

/** Sort an item's groups by their group values. */
function byGroup(groups: readonly AggregateGroup[]): AggregateGroup[] {
    return groups.toSorted((left, right) =>
        JSON.stringify(left.group) < JSON.stringify(right.group) ? -1 : 1,
    );
}

test("resume or reshape subscriptions", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const subscription = {
        name: "notes",
        publication: "queries",
        scope: "inbox",
        target: "inbox",
        parameters: { queries: { open: { object: "note" } } },
    };
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 4 };

    // complete a snapshot of the subscription, decided under an access its source marks
    await notes.register(local);
    const access = "access-digest";
    const snapshot: Page = { reset: true, complete: true, changes: [], position, access };
    await Array.fromAsync(
        notes.apply(local, [snapshot], {
            isHome: () => false,
            subscription,
            audience: "contained",
            direction: "pull",
        }),
    );

    // resume it, reshape it under other parameters, and snapshot another publication or name, each with the replica's log
    const reshaped = { ...subscription, parameters: { queries: { all: { object: "note" } } } };
    const origin = (await local.log.position()).log;
    expect([
        await notes.resume(local, subscription),
        await notes.resume(local, reshaped),
        await notes.resume(local, { ...subscription, publication: "chain" }),
        await notes.resume(local),
    ]).toEqual([
        { after: position, access, origin },
        { after: position, previous: subscription.parameters, access, origin },
        { origin },
        { after: position, access, origin },
    ]);
});

test("end silent streams", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const { clock } = simulation;
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const page = (sequence: number): Page => ({
        reset: sequence === 4,
        complete: true,
        changes: [],
        position: { log: LOG, epoch, sequence },
    });

    // follow a source that sends a snapshot, then a beat once asked, then nothing, and nothing on resuming
    const beat = Promise.withResolvers<void>();
    const controller = new AbortController();
    let streams = 0;
    const reasons: string[] = [];
    const following = notes.follow(
        local,
        async function* (_from, signal) {
            streams += 1;
            if (streams === 1) {
                yield page(4);
                await beat.promise;
                yield page(5);
            }
            await waitAborted(signal);
            reasons.push(signal.reason instanceof Error ? signal.reason.message : "none");
        },
        controller.signal,
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => {},
            lag: 30_000,
        },
    );
    const isLive = () => new ReplicaSet(local).isLive("notes", "inbox", LAG);

    // receive the snapshot, stay live through a beat inside the lag, then go silent past the lag
    await simulation.until(() => isLive());
    const live = isLive();
    await simulation.jump(clock.now() + 20_000);
    beat.resolve();
    await simulation.run(clock.now());
    await simulation.sleep(20_000);
    const beaten = isLive();
    await simulation.sleep(20_000);
    const silent = isLive();
    const kept = streams;

    // end the silent stream to resume once the second lag passes without a page, warning of it
    await simulation.sleep(30_000);
    controller.abort();
    await simulation.wait(following);
    const warned = simulation.telemetry.logs
        .filter((record) => record.severityText === "WARN")
        .map((record) => [
            record.eventName,
            record.attributes["destack.replica.name"],
            record.attributes["destack.replica.received"],
        ]);
    // end the silent stream with its reason, and the last with the follow's own abort
    expect({ live, beaten, silent, kept, streams, stopped: isLive(), warned, reasons }).toEqual({
        live: true,
        beaten: true,
        silent: false,
        kept: 1,
        streams: 2,
        stopped: false,
        warned: [["destack.replica.silenced", "notes", true]],
        reasons: ["the stream sent no page for two lags", "The operation was aborted."],
    });
});

test("fail a wait on a failed replica until it follows again", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const options = {
        network: simulation.network.of("replica"),
        synced: () => {},
        lag: 30_000,
        isHome: () => false,
    };
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const position = (sequence: number) => ({ log: LOG, epoch, sequence });
    const page = (sequence: number): Page => ({
        reset: true,
        complete: true,
        changes: [],
        position: position(sequence),
    });
    const waited = () =>
        new ReplicaSet(local).wait("inbox", position(4), new AbortController().signal).then(
            () => undefined,
            (error: unknown) => {
                const failure = Failure.of(error);
                const cause =
                    error instanceof Error && error.cause !== undefined
                        ? Failure.of(error.cause).message
                        : undefined;

                return [failure.reason, failure.message, cause];
            },
        );

    // follow a page at sequence 2, then fail on the source's refusal
    const failing = notes
        .follow(
            local,
            async function* () {
                yield page(2);
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    "relation 'id' is invalid: undeclared by 'scope'",
                );
            },
            new AbortController().signal,
            options,
        )
        .catch(() => undefined);
    await simulation.wait(failing);

    // wait for sequence 4, failing at once
    const started = simulation.clock.now();
    const refused = await simulation.wait(waited());
    const elapsed = simulation.clock.now() - started;

    // follow again, bringing sequence 4, and wait for it
    const controller = new AbortController();
    const following = notes.follow(
        local,
        async function* (_from, signal) {
            yield page(4);
            await waitAborted(signal);
        },
        controller.signal,
        options,
    );
    const passed = await simulation.wait(waited());
    controller.abort();
    await simulation.wait(following);

    // expect the follow failure on the replica until the next follow
    expect({ refused, elapsed, passed }).toEqual({
        refused: ["QUERY_INVALID", "relation 'id' is invalid: undeclared by 'scope'", undefined],
        elapsed: 0,
        passed: undefined,
    });
});

/** Follow one page, then stop or fail, reading the outcome and the timers left. */
async function waitsLeftAfter(end: "stop" | "failure") {
    // follow one page, then stop or fail, and count the timers still keeping the process alive
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const controller = new AbortController();
    const following = notes
        .follow(
            local,
            async function* (_from, signal) {
                yield {
                    reset: true,
                    complete: true,
                    changes: [],
                    position: {
                        log: LOG,
                        epoch: "01996ab0-0000-7000-8000-000000000001",
                        sequence: 4,
                    },
                };
                if (end === "failure") {
                    throw new Error("the source closed");
                }
                await waitAborted(signal);
            },
            controller.signal,
            {
                isHome: () => false,
                network: simulation.network.of("replica"),
                synced: () => {},
                lag: 30_000,
            },
        )
        .then(
            () => "stopped",
            (error: unknown) => String(error),
        );
    await simulation.until(() => new ReplicaSet(local).marked("notes", "inbox") !== undefined);
    if (end === "stop") {
        controller.abort();
    }
    const outcome = await simulation.wait(following);
    await local.close();

    return { outcome, waits: simulation.clock.fail(new Error("the test ended")) };
}

test("stop silence timers on failure", async () => {
    // leave as many timers after a failure as after a stop
    const stopped = await waitsLeftAfter("stop");
    const failed = await waitsLeftAfter("failure");
    expect({
        stopped: stopped.outcome,
        failed: failed.outcome,
        isEqual: failed.waits === stopped.waits,
    }).toEqual({
        stopped: "stopped",
        failed: "Error: the source closed",
        isEqual: true,
    });
});

test("skip arming silence while waiting on a dormant source", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    let wake!: () => void;
    const dormant = new Promise<void>((resolve) => {
        wake = resolve;
    });
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
        entered = resolve;
    });
    let opened = 0;
    let synced = 0;
    const controller = new AbortController();

    // start following with a wait that stays pending past two lags
    const following = notes.follow(
        local,
        async function* (_from, signal) {
            opened += 1;
            yield {
                reset: true,
                complete: true,
                changes: [],
                position: { log: LOG, epoch, sequence: 1 },
            };
            await waitAborted(signal);
        },
        controller.signal,
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => {
                synced += 1;
            },
            lag: 30_000,
            wait: () => {
                entered();

                return dormant;
            },
        },
    );

    // advance well past two lags while dormant and confirm the source did not open or silence
    await waiting;
    await simulation.sleep(180_000);
    const beforeWake = { opened, synced };

    // wake the source and confirm it opens once and syncs
    wake();
    await simulation.until(() => synced === 1);
    controller.abort();
    await simulation.wait(following);
    await local.close();

    expect({ beforeWake, afterWake: { opened, synced } }).toEqual({
        beforeWake: { opened: 0, synced: 0 },
        afterWake: { opened: 1, synced: 1 },
    });
});

test("keep live across follows", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const isLive = () => new ReplicaSet(local).isLive("notes", "inbox", LAG);

    // follow a source that sends one page, then stop the follow
    const followOnce = async (sequence: number) => {
        const controller = new AbortController();
        const following = notes.follow(
            local,
            async function* (_from, signal) {
                yield {
                    reset: sequence === 4,
                    complete: true,
                    changes: [],
                    position: { log: LOG, epoch, sequence },
                };
                await waitAborted(signal);
            },
            controller.signal,
            {
                isHome: () => false,
                network: simulation.network.of("replica"),
                synced: () => {},
                lag: 30_000,
            },
        );
        await simulation.until(() => {
            const marked = new ReplicaSet(local).marked("notes", "inbox");

            return (
                marked !== undefined &&
                "position" in marked &&
                marked.position.sequence === sequence
            );
        });
        controller.abort();
        await simulation.wait(following);
    };

    // stay live past the first follow's stop and through the next follow, then release the lag after the last page
    await followOnce(4);
    const stopped = isLive();
    await simulation.sleep(20_000);
    await followOnce(5);
    await simulation.sleep(20_000);
    const continued = isLive();
    await simulation.sleep(10_000);
    expect({ stopped, continued, lapsed: isLive() }).toEqual({
        stopped: true,
        continued: true,
        lapsed: false,
    });
});

test("move past bare pages", async () => {
    const simulation = testSimulation({ seed: 1, start: 1000 });
    const local = await openReplica({ simulation, tables: [...TABLES, ...predictionTables] });
    const subscription = {
        name: "notes",
        publication: "queries",
        scope: "inbox",
        target: "inbox",
        parameters: { queries: { open: { object: "note" } } },
    };
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const page = (sequence: number, extra: Partial<Page> = {}): Page => ({
        reset: false,
        complete: true,
        changes: [],
        position: { log: LOG, epoch, sequence },
        ...extra,
    });

    // measure three beats after a snapshot
    const beat = async (name: string, prediction?: Prediction) => {
        const notes = new Replica({ name, scope: "inbox", tables: [note] });
        const costs: Record<string, number>[] = [];
        let mark: Recording | undefined;
        const measure = async () => {
            if (mark !== undefined) {
                const later = await Recording.read(simulation.telemetry);
                costs.push(later.since(mark).queries());
            }
        };
        const pages = async function* () {
            const scopes = ["inbox"];
            yield page(4, { reset: true, scopes, access: "reader" });
            for (const next of [page(4), page(7), page(7, { scopes })]) {
                // close the previous page's window
                await measure();
                mark = await Recording.read(simulation.telemetry);
                yield next;
            }
        };
        const named = { ...subscription, name };
        await Array.fromAsync(
            notes.apply(local, pages(), {
                isHome: () => false,
                subscription: named,
                audience: "contained",
                direction: "pull",
                ...(prediction === undefined ? {} : { prediction }),
            }),
        );
        await measure();

        return { costs, recorded: (await notes.resume(local, named)).after?.sequence };
    };
    const prediction = new Prediction({
        tables: () => [note],
        predict: async () => undefined,
        reads: () => [note[TABLE].sqlName],
    });

    // expect bare pages to cost nothing, reading a prediction's mutations only on the first beat
    const mutations = { "queries{SELECT:destack__sync__mutation}": 1 };
    expect({
        unpredicted: await beat("notes"),
        predicted: await beat("predicted", prediction),
    }).toEqual({
        unpredicted: { costs: [{}, {}, {}], recorded: 4 },
        predicted: { costs: [mutations, {}, {}], recorded: 4 },
    });
});

test("report current replicas", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const subscription = {
        name: "notes",
        publication: "queries",
        scope: "inbox",
        target: "inbox",
        parameters: { queries: { open: { object: "note" } } },
    };
    const reshaped = { ...subscription, parameters: { queries: { all: { object: "note" } } } };
    const position = { log: LOG, epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 4 };
    const snapshot: Page = { reset: true, complete: true, changes: [], position };
    const current = async () => [
        await new ReplicaSet(local).isCurrent(subscription),
        await new ReplicaSet(local).isCurrent(reshaped),
    ];

    // report neither before the first run, then only the completed request
    await notes.register(local);
    const registered = await current();
    await Array.fromAsync(
        notes.apply(local, [snapshot], {
            isHome: () => false,
            subscription,
            audience: "contained",
            direction: "pull",
        }),
    );
    const completed = await current();

    // report the reshaped request once a run of it completes, and no longer the first
    const next = { ...snapshot, position: { ...position, sequence: 5 } };
    await Array.fromAsync(
        notes.apply(local, [next], {
            isHome: () => false,
            subscription: reshaped,
            audience: "contained",
            direction: "pull",
        }),
    );
    expect({ registered, completed, reshaped: await current() }).toEqual({
        registered: [false, false],
        completed: [true, false],
        reshaped: [false, true],
    });
});

/** Read a database's labels, ordered by id. */
async function readLabels(database: DatabaseConnection) {
    return await database.select().from(label).orderBy(label.id);
}

/** Follow a replica of the inbox's labels until it arrives at the source's position. */
async function syncLabels(
    labels: Replica,
    source: DatabaseConnection,
    local: DatabaseConnection,
    feed: Feed,
    network: Pick<Network, "online">,
): Promise<void> {
    // follow the replica's queries from the feed until it arrives at the source's position
    const controller = new AbortController();
    const following = labels.follow(
        local,
        (from, signal) => feed.subscribe(labels.queries, from.after, signal),
        controller.signal,
        { isHome: () => false, network, synced: () => {} },
    );
    await new ReplicaSet(local).wait(
        labels.scope,
        await source.log.position(),
        AbortSignal.timeout(5000),
    );
    controller.abort();
    await following;
}

/** Units with a predefined row every database stores. */
const unit = defineTable(
    "unit",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        name: text("name").notNull(),
    },
    { log: {}, predefined: [{ id: "metre", scope: "inbox", name: "Metre" }] },
);

test("leave predefined rows out", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation, tables: [unit, ...replicaTables] });
    const local = await openReplica({
        simulation,
        tables: defineDatabase({ name: "replica", tables: replicaTables, replicated: [unit] }),
    });
    const feed = new Feed(source, [unit, replicaPosition]);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(unit).values({ id: "foot", scope: "inbox", name: "Foot" }),
    );

    // replicate the units, including only the written one
    const units = new Replica({ name: "work", scope: "inbox", tables: [unit] });
    await syncLabels(units, source, local, feed, simulation.network.of("replica"));
    const included = await local.select({ key: replicaKey.key }).from(replicaKey);
    const replicated = await local.select().from(unit).orderBy(asc(unit.id));

    // drop the replica, which deletes the written unit and retains the predefined one
    await Replica.drop(local, units, { isHome: () => false });
    expect({
        included: included.map((row) => row.key),
        replicated,
        stored: await local.select().from(unit),
    }).toEqual({
        included: [Key.name(unit, { id: "foot" })],
        replicated: [
            { id: "foot", scope: "inbox", name: "Foot" },
            { id: "metre", scope: "inbox", name: "Metre" },
        ],
        stored: [{ id: "metre", scope: "inbox", name: "Metre" }],
    });
});

test("drop a replica without tables", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation, tables: [unit, ...replicaTables] });
    const local = await openReplica({
        simulation,
        tables: defineDatabase({ name: "replica", tables: replicaTables, replicated: [unit] }),
    });
    const feed = new Feed(source, [unit, replicaPosition]);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(unit).values({ id: "foot", scope: "inbox", name: "Foot" }),
    );
    const units = new Replica({ name: "work", scope: "inbox", tables: [unit] });
    await syncLabels(units, source, local, feed, simulation.network.of("replica"));

    // drop it without its tables, retaining the predefined unit
    await Replica.drop(
        local,
        { name: "work", scope: "inbox", tables: [] },
        { isHome: () => false },
    );
    expect({
        stored: await local.select().from(unit),
        held: await local.select().from(replicaPosition),
        isReplicated: await ReplicaSet.isReplicated(local.snapshot(), "inbox"),
    }).toEqual({
        stored: [{ id: "metre", scope: "inbox", name: "Metre" }],
        held: [],
        isReplicated: false,
    });
});

/** Follow a replica from a feed until aborted, confirming the source's head on each wait. */
function followConfirmed(
    replica: Replica,
    local: DatabaseConnection,
    source: DatabaseConnection,
    feed: Feed,
    signal: AbortSignal,
    network: Pick<Network, "online">,
) {
    // follow the feed
    const following = replica.follow(
        local,
        (from, subscribed) => feed.subscribe(replica.queries, from.after, subscribed),
        signal,
        { isHome: () => false, network, synced: () => {} },
    );

    // beat the feed once it read the source's head, and wait for the replica to arrive at it
    const confirmed = async () => {
        const position = await source.log.position();
        const waiting = AbortSignal.timeout(5000);
        await feed.next(position.sequence - 1, waiting);
        feed.beat();

        return new ReplicaSet(local).wait(replica.scope, position, waiting);
    };

    return { following, confirmed };
}

/** Follow a replica's queries from a feed. */
function followFrom(feed: Feed, replica: Replica) {
    return (from: Resumption, signal: AbortSignal) =>
        feed.subscribe(replica.queries, from.after, signal);
}

/** List the identifiers each page changes. */
function changedIds(pages: readonly Page[]): unknown[][] {
    return pages.map((page) => page.changes.map((change) => change.row["id"]));
}

/** Split pages into the identifiers the changing ones write and whether the rest are bare. */
function splitPages(pages: readonly Page[]) {
    return {
        written: changedIds(pages.filter((page) => page.changes.length > 0)),
        isRestBare: pages.every(
            (page) => page.complete && (page.changes.length > 0 || !page.reset),
        ),
    };
}

/** Follow a replica's queries from a feed as its database does, recording each page it receives. */
function recordFrom(feed: Feed, replica: Replica, received: Page[]) {
    return async function* (from: Resumption, signal: AbortSignal): AsyncGenerator<Page> {
        for await (const page of followFrom(feed, replica)(from, signal)) {
            received.push(page);
            yield page;
        }
    };
}

/** Links from one row to another of any scope, as subject sets point at sets. */
const link = defineTable(
    "replica_link",
    {
        /** The link's key. */
        id: text("id").primaryKey(),
        /** The scope the link lives in. */
        scope: text("scope").notNull(),
        /** The link it points at, absent for an end. */
        target: text("target"),
    },
    { log: {} },
);

/** A link's targets: the links whose key it points at. */
const TARGETS: Relation = {
    table: link,
    cardinality: "many",
    on: { kind: "key", column: "id", parent: "target" },
};

test("include two-step links", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // chain a scope's links, beside one more step and a spare
    const tables = [link, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(link).values([
                { id: "a1", scope: "a", target: "a2" },
                { id: "a2", scope: "a", target: "a3" },
                { id: "a3", scope: "a", target: "a4" },
                { id: "a4", scope: "a", target: null },
                { id: "a5", scope: "a", target: null },
            ]),
    );

    // replicate the first link with its targets two steps deep
    const feed = new Feed(source, [link, replicaPosition]);
    const links = new Replica({
        name: "links",
        scope: "a",
        tables: [link],
        where: new Map([[link, [{ id: "a1" }]]]),
        includes: new Map([[link, { targets: { with: { targets: true } } }]]),
        relations: new Relations(new Map([[link, { targets: TARGETS }]])),
    });
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        links,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    const linkedRows = async () =>
        (await local.select({ id: link.id }).from(link).orderBy(asc(link.id))).map((row) => row.id);
    await confirmed();
    const linked = await linkedRows();

    // point a2 at a5, retaining a5 and letting a3 go
    await source.transaction(
        async (transaction) =>
            await transaction.update(link).set({ target: "a5" }).where(eq(link.id, "a2")),
    );
    await confirmed();
    const relinked = await linkedRows();
    controller.abort();
    await simulation.wait(following);
    expect({ linked, relinked }).toEqual({
        linked: ["a1", "a2", "a3"],
        relinked: ["a1", "a2", "a5"],
    });
});

test("hold included comments", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // keep two tasks with a comment each in one folder
    const tables = [task, comment, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    const row = { scope: "a", projectId: null, state: "open" as const, points: null, title: null };
    await source.transaction(async (transaction) => {
        await transaction.insert(task).values([
            { ...row, id: "t1", rank: 1, isSecret: false },
            { ...row, id: "t2", rank: 2, isSecret: false },
        ]);
        await transaction.insert(comment).values([
            { id: "c1", scope: "a", taskId: "t1", position: 1 },
            { id: "c2", scope: "a", taskId: "t2", position: 1 },
        ]);
    });

    // replicate the first task with its comments
    const feed = new Feed(source, [task, comment, replicaPosition]);
    const commented = new Replica({
        name: "commented",
        scope: "a",
        tables: [task],
        where: new Map([[task, [{ id: "t1" }]]]),
        includes: new Map([[task, { comments: true }]]),
        relations,
    });
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        commented,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    await confirmed();
    const held = {
        tasks: (await local.select({ id: task.id }).from(task)).map((each) => each.id),
        comments: (await local.select({ id: comment.id }).from(comment)).map((each) => each.id),
    };
    controller.abort();
    await simulation.wait(following);

    // hold the included comment, query the task alone, and refuse capturing the comments
    expect({
        held,
        tables: commented.tables.map((each) => each[TABLE].sqlName),
        queried: Object.keys(commented.queries),
        captured: await refusal(Promise.resolve().then(() => commented.captured)),
    }).toEqual({
        held: { tasks: ["t1"], comments: ["c1"] },
        tables: [task[TABLE].sqlName, comment[TABLE].sqlName],
        queried: [
            `${task[TABLE].sqlName}:${Digest.name({ id: "t1" })}`,
            replicaPosition[TABLE].sqlName,
        ],
        captured: [
            "BAD_REQUEST",
            "SCOPE_INVALID",
            "replica 'commented' is invalid: rows of other tables are not capturable",
        ],
    });
});

test("prune by many conditions", async () => {
    // store one note at the source, and two stale notes in the replica
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation });
    const stale = ["last", "none"].map((id) => ({ ...first, id }));
    await source.transaction(async (transaction) => await transaction.insert(note).values(first));
    await local.transaction(async (transaction) => await transaction.insert(note).values(stale));

    // replicate notes by 1500 conditions, whose last matches a stale note
    const ids = Array.from({ length: 1498 }, (_, index) => `n${index}`);
    const notes = new Replica({
        name: "notes",
        scope: "inbox",
        tables: [note],
        where: new Map([[note, ["a", ...ids, "last"].map((id) => ({ id }))]]),
    });
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        notes,
        local,
        source,
        new Feed(source, [note, replicaPosition]),
        controller.signal,
        simulation.network.of("replica"),
    );
    await confirmed();
    controller.abort();
    await simulation.wait(following);

    const left = await local.select({ id: note.id }).from(note).orderBy(asc(note.id));
    expect(left.map((row) => row.id)).toEqual(["a", "none"]);
});

test("prune by related conditions", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // keep an open and a done task with a comment each
    const tables = [task, comment, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables });
    const row = { scope: "a", projectId: null, points: null, title: null, isSecret: false };
    await source.transaction(async (transaction) => {
        await transaction.insert(task).values([
            { ...row, id: "t1", state: "open", rank: 1 },
            { ...row, id: "t2", state: "done", rank: 2 },
        ]);
        await transaction.insert(comment).values([
            { id: "c1", scope: "a", taskId: "t1", position: 1 },
            { id: "c2", scope: "a", taskId: "t2", position: 1 },
        ]);
    });

    // replicate the comments of open tasks, which the replica holds no task of
    const feed = new Feed(source, [task, comment, replicaPosition]);
    const filtered = new Replica({
        name: "filtered",
        scope: "a",
        tables: [comment],
        where: new Map([[comment, [{ task: { state: "open" } }]]]),
        relations,
    });
    const controller = new AbortController();
    const { following, confirmed } = followConfirmed(
        filtered,
        local,
        source,
        feed,
        controller.signal,
        simulation.network.of("replica"),
    );
    const held = async () =>
        (await local.select({ id: comment.id }).from(comment).orderBy(asc(comment.id))).map(
            (each) => each.id,
        );
    await confirmed();
    const opened = await held();

    // close the first task and open the second, moving the replica to the second's comment
    await source.transaction(async (transaction) => {
        await transaction.update(task).set({ state: "done" }).where(eq(task.id, "t1"));
        await transaction.update(task).set({ state: "open" }).where(eq(task.id, "t2"));
    });
    await confirmed();
    const moved = await held();
    controller.abort();
    await simulation.wait(following);
    expect({ opened, moved }).toEqual({ opened: ["c1"], moved: ["c2"] });
});

test("read the reflections in a transaction another read waits for", async () => {
    // follow the commits of the tables, as the cache of the reflections needs
    const environment = testSimulation({ seed: 1, start: START }).environment("database");
    const { database } = await TestDatabase.create(replicaTables, {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(async () => await database.close());
    await database.migrate(replicaTables, { scope: "test" });
    await new ReplicaSet(database).recorded();

    // read them outside the transaction first, then in it
    const { outside, inside } = await database.transaction(async (transaction) => {
        const waiting = new ReplicaSet(database).reflections();

        return { outside: waiting, inside: await new ReplicaSet(transaction).reflections() };
    });

    expect({ outside: await outside, inside }).toEqual({ outside: [], inside: [] });
});

/** Define jobs whose source is of some kinds. */
function jobsOf(kinds: readonly [string, ...string[]]) {
    return defineTable(
        "job",
        {
            /** The job's key. */
            id: text("id").primaryKey(),
            /** The folder the job lives in. */
            scope: text("scope").notNull(),
            /** Where the job reads. */
            source: json("source", schema.object({ kind: schema.enum(kinds) })).notNull(),
        },
        { log: {} },
    );
}

test("leave out rows of a later kind until an upgrade", async () => {
    // replicate jobs in a release that lacks one kind
    const simulation = testSimulation({ seed: 1, start: START });
    const jobs = jobsOf(["file"]);
    const local = await open({ simulation, tables: [jobs, ...replicaTables] });
    const work = new Replica({ name: "work", scope: "inbox", tables: [jobs] });
    let sequence = 0;
    const page = (
        rows: Readonly<Record<string, string>>,
        options: Partial<Pick<Page, "reset">> & { readonly operation?: "delete" } = {},
    ): Page => ({
        reset: options.reset ?? false,
        complete: true,
        changes: Object.entries(rows).map(([id, kind]) => ({
            table: jobs[TABLE].sqlName,
            operation: options.operation ?? "update",
            row: { id, scope: "inbox", source: { kind } },
        })),
        position: { log: LOG, epoch: LOG, sequence: (sequence += 1) },
    });
    const read = async (table: typeof jobs, replica: Replica) => {
        const { gaps } = await replica.inspect(local);
        const rows = await local.select().from(table).orderBy(asc(table.id));

        return { shown: rows.map(({ id, source }) => `${id}: ${source.kind}`), gaps };
    };

    // read a snapshot with a job of that kind, then change jobs to it and back, and delete one
    const states = [];
    for (const each of [
        page({ import: "file", export: "web", backup: "file" }, { reset: true }),
        page({ import: "web", digest: "file" }),
        page({ export: "file" }),
        page({ import: "web" }, { operation: "delete" }),
        page({ backup: "web" }),
    ]) {
        await replicate(work, local, [each]);
        states.push(await read(jobs, work));
    }
    const { position } = await work.inspect(local);
    expect({ states, position }).toEqual({
        states: [
            { shown: ["backup: file", "import: file"], gaps: 1 },
            { shown: ["backup: file", "digest: file"], gaps: 2 },
            { shown: ["backup: file", "digest: file", "export: file"], gaps: 1 },
            { shown: ["backup: file", "digest: file", "export: file"], gaps: 0 },
            { shown: ["digest: file", "export: file"], gaps: 1 },
        ],
        position: { log: LOG, epoch: LOG, sequence: 5 },
    });

    // read every job again once the release has the kind, though the columns stay the same
    const later = jobsOf(["file", "web"]);
    await local.migrate([later, ...replicaTables], { scope: TEST_SCOPE });
    const upgraded = new Replica({ name: "work", scope: "inbox", tables: [later] });
    const resumed = await upgraded.position(local);
    const unavailable = [
        "SERVICE_UNAVAILABLE",
        "REPLICA_UNAVAILABLE",
        "replica of 'inbox' is unavailable: missing snapshot of its tables",
    ];
    const staged = { ...page({ import: "web" }), complete: false };
    expect([
        await refusal(replicate(upgraded, local, [page({ digest: "web" })])),
        await refusal(replicate(upgraded, local, [staged, page({ digest: "web" })])),
        await read(later, upgraded),
    ]).toEqual([unavailable, unavailable, { shown: ["digest: file", "export: file"], gaps: 1 }]);
    await replicate(upgraded, local, [
        page({ export: "file", backup: "web", digest: "file" }, { reset: true }),
    ]);
    expect({ resumed, ...(await read(later, upgraded)) }).toEqual({
        resumed: undefined,
        shown: ["backup: web", "digest: file", "export: file"],
        gaps: 0,
    });

    // follow on from the snapshot
    await replicate(upgraded, local, [page({ digest: "web" })]);
    expect(await read(later, upgraded)).toEqual({
        shown: ["backup: web", "digest: web", "export: file"],
        gaps: 0,
    });
});

test("skip returned copies of home rows", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
        // follow the inbox's notes from their home, and follow the copies back
        const simulation = testSimulation({ seed, start: START });
        const random = new Random(seed);
        const home = await openReplica({ simulation });
        const other = await openReplica({ simulation });
        await home.transaction(async (transaction) => await transaction.insert(note).values(first));
        const controller = new AbortController();
        const network = simulation.network.of("replica");
        const received: { readonly there: Page[]; readonly back: Page[] } = { there: [], back: [] };
        const follow = (
            name: "there" | "back",
            [source, target]: readonly [DatabaseConnection, DatabaseConnection],
        ) => {
            const replica = new Replica({ name, scope: "inbox", tables: [note] });
            const pages = recordFrom(
                new Feed(source, [note, replicaPosition]),
                replica,
                received[name],
            );

            return replica.follow(
                target,
                async function* (from, signal) {
                    for await (const page of pages(from, signal)) {
                        await simulation.clock.sleep(random.integer(20));
                        yield page;
                    }
                },
                controller.signal,
                {
                    network,
                    synced: () => {},
                    isHome: (_table, row) => target === home && row["scope"] === "inbox",
                },
            );
        };
        const following = Promise.all([
            follow("there", [home, other]),
            follow("back", [other, home]),
        ]);
        await simulation.sleep(1000);

        // update the note twice before the first copy returns
        for (const title of ["Second", "Third"]) {
            await home.transaction(
                async (transaction) =>
                    await transaction.update(note).set({ title }).where(eq(note.id, "a")),
            );
        }
        await simulation.sleep(1000);
        const copies = () =>
            [received.there, received.back].map((pages) =>
                changedIds(pages)
                    .flat()
                    .filter((id) => id !== undefined),
            );
        const settled = copies();
        await simulation.sleep(60_000);
        controller.abort();
        await simulation.wait(following);

        // read the newest title on both sides, with no copy sent after them and none listed at home
        expect({
            seed,
            home: await titlesOf(home),
            other: await titlesOf(other),
            listed: await home.select().from(replicaKey),
            copies: copies(),
        }).toEqual({ seed, home: ["Third"], other: ["Third"], listed: [], copies: settled });
    }
});

test("leave home rows after copies end", async () => {
    // list four notes as copies, three of which live here
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const page = (sequence: number, changes: Page["changes"], reset = false): Page => ({
        reset,
        complete: true,
        changes,
        position: { log: LOG, epoch, sequence },
    });
    const apply = async (pages: readonly Page[]) =>
        await Array.fromAsync(
            notes.apply(local, pages, { isHome: (_table, row) => row["id"] !== "copy" }),
        );
    await replicate(notes, local, [
        page(
            1,
            ["a", "b", "c", "copy"].map((id) => noteInsert(id)),
            true,
        ),
    ]);
    const state = async () => ({
        rows: (await local.select().from(note)).map((row) => row.id).toSorted(),
        listed: (await local.select().from(replicaKey)).map((row) => row.key).toSorted(),
    });

    // delete one, leave another out of a snapshot, then drop the replica
    await apply([page(2, [{ ...noteInsert("a"), operation: "delete" }])]);
    const deleted = await state();
    await apply([page(3, [noteInsert("c"), noteInsert("copy")], true)]);
    const pruned = await state();
    await Replica.drop(local, notes, { isHome: (_table, row) => row["id"] !== "copy" });

    // expect every row that lives here, and only the copy gone
    expect({ deleted, pruned, dropped: await state() }).toEqual({
        deleted: {
            rows: ["a", "b", "c", "copy"],
            listed: ["b", "c", "copy"].map((id) => Key.name(note, { id })),
        },
        pruned: { rows: ["a", "b", "c", "copy"], listed: [Key.name(note, { id: "copy" })] },
        dropped: { rows: ["a", "b", "c"], listed: [] },
    });
});

test("refuse duplicate keys of home rows", async () => {
    // write an alias here, and follow two of another folder, one of the same name
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation, tables: [alias, ...replicaTables] });
    await local.transaction(
        async (transaction) =>
            await transaction.insert(alias).values({ id: "own", scope: "inbox", name: "red" }),
    );
    const aliases = new Replica({ name: "aliases", scope: "archive", tables: [alias] });
    const insert = (id: string, name: string) => ({
        table: alias[TABLE].sqlName,
        operation: "insert" as const,
        row: alias[TABLE].encode({ id, scope: "archive", name }),
    });
    await Array.fromAsync(
        aliases.apply(
            local,
            [
                {
                    reset: true,
                    complete: true,
                    changes: [insert("same", "red"), insert("other", "blue")],
                    position: {
                        log: LOG,
                        epoch: "01996ab0-0000-7000-8000-000000000001",
                        sequence: 1,
                    },
                },
            ],
            { isHome: (_table, row) => row["scope"] === "inbox" },
        ),
    );

    // expect the other copy beside the row at home, and one warning
    expect({
        rows: (await local.select().from(alias).orderBy(asc(alias.id))).map((row) => row.id),
        gaps: (await aliases.inspect(local)).gaps,
        warned: simulation.telemetry.logs
            .filter(({ eventName }) => eventName === "destack.replica.gap")
            .map(({ attributes }) => [
                attributes["destack.replica.table"],
                attributes["destack.replica.key"],
                attributes["error.message"],
            ]),
    }).toEqual({
        rows: ["other", "own"],
        gaps: 1,
        warned: [
            [
                alias[TABLE].sqlName,
                Key.name(alias, { id: "same" }),
                "unique key of a row that lives here",
            ],
        ],
    });
});

test("retain referenced parent rows when excluding a replica", async () => {
    // declare a parent table and a child table with a foreign key
    const owner = defineTable(
        "owner",
        {
            /** The owner's key. */
            id: text("id").primaryKey(),
            /** The folder the owner lives in. */
            scope: text("scope").notNull(),
        },
        { log: {} },
    );
    const item = defineTable(
        "item",
        {
            /** The item's key. */
            id: text("id").primaryKey(),
            /** The folder the item lives in. */
            scope: text("scope").notNull(),
            /** The owning parent. */
            ownerId: text("owner_id")
                .notNull()
                .references(() => owner.id),
        },
        { log: {} },
    );

    // follow two owners and two items, one item living at home and one owned by another replica
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation, tables: [owner, item, ...replicaTables] });
    const epoch = "01996ab0-0000-7000-8000-000000000001";
    const ownerInsert = (id: string) => ({
        table: owner[TABLE].sqlName,
        operation: "insert" as const,
        row: owner[TABLE].encode({ id, scope: "remote" }),
    });
    const itemInsert = (id: string, ownerId: string, scope = "remote") => ({
        table: item[TABLE].sqlName,
        operation: "insert" as const,
        row: item[TABLE].encode({ id, scope, ownerId }),
    });
    const full = new Replica({ name: "chain", scope: "remote", tables: [owner, item] });
    const other = new Replica({ name: "other", scope: "remote", tables: [item] });
    await Array.fromAsync(
        full.apply(
            local,
            [
                {
                    reset: true,
                    complete: true,
                    changes: [
                        ownerInsert("o-home"),
                        ownerInsert("o-other"),
                        ownerInsert("o-unused"),
                        itemInsert("i-home", "o-home", "local"),
                        itemInsert("i-other", "o-other"),
                        itemInsert("i-unused", "o-unused"),
                    ],
                    position: { log: LOG, epoch, sequence: 1 },
                },
            ],
            { isHome: () => false },
        ),
    );
    await Array.fromAsync(
        other.apply(
            local,
            [
                {
                    reset: true,
                    complete: true,
                    changes: [itemInsert("i-other", "o-other")],
                    position: { log: LOG, epoch, sequence: 1 },
                },
            ],
            { isHome: () => false },
        ),
    );

    // narrow the replica so both owner and item are retired while home and other items survive
    const narrower = new Replica({ name: "chain", scope: "remote", tables: [] });
    await Array.fromAsync(
        narrower.apply(
            local,
            [
                {
                    reset: true,
                    complete: true,
                    changes: [],
                    position: { log: LOG, epoch, sequence: 2 },
                },
            ],
            { isHome: (_table, row) => row["scope"] === "local" },
        ),
    );

    // expect the two referenced owners and their surviving items, and the unused pair gone
    expect({
        owners: (await local.select().from(owner).orderBy(asc(owner.id))).map((row) => row.id),
        items: (await local.select().from(item).orderBy(asc(item.id))).map((row) => row.id),
    }).toEqual({
        owners: ["o-home", "o-other"],
        items: ["i-home", "i-other"],
    });
});

/** List the titles of a database's notes. */
async function titlesOf(database: DatabaseConnection): Promise<string[]> {
    return (await database.select().from(note)).map((row) => row.title);
}
