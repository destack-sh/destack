import { expect, test } from "@destack/test";
import { asc, defineTable, eq, json, TABLE, type Table, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Replica } from "../replica/replica.ts";
import { replicaTables } from "../replica/table.ts";
import { Page, PAGE_BYTES } from "../query/page.ts";
import type { Query } from "../query/query.ts";
import { first, note, open, replicate, tag, START } from "../test/fixture.ts";
import type { Call, Mutation } from "../call/index.ts";
import { Prediction } from "./prediction.ts";
import { mutation, predictionTables, type Refusal } from "./table.ts";
import { schema, found, nth, zip } from "@destack/schema";
import { testSimulation } from "@destack/test/world";

/** The release the calls were made against. */
const RELEASE = "2026.9.0";

/** The package-qualified note type the calls call. */
const NOTE_TYPE = {
    packageId: schema.identifier("package").parse("package-01996ab0-0000-7000-8000-000000000001"),
    type: "note",
};

/** The source log. */
const LOG = "01996ab0-0000-7000-8000-0000000000aa";

/** Another source's log. */
const OTHER_LOG = "01996ab0-0000-7000-8000-0000000000bb";

/** The source log's epoch. */
const EPOCH = "01996ab0-0000-7000-8000-000000000001";

/** The mutation a checked-out branch edits. */
const BRANCH_ID = "01996ab0-0000-7000-8000-00000000000d";

/** The request identifiers of three mutations, in order. */
const IDS = [
    "01996ab0-0000-7000-8000-00000000000a",
    "01996ab0-0000-7000-8000-00000000000b",
    "01996ab0-0000-7000-8000-00000000000c",
] as const;

/** The note identifiers the three mutations create, in order. */
const NOTES = ["a", "b", "c"] as const;

/** The input of a note's creation. */
const NoteInput = schema.object({ id: schema.string(), title: schema.string() });

/** Predict a mutation by creating each named note. */
async function predict(transaction: DatabaseConnection, predicted: Mutation): Promise<void> {
    for (const call of predicted.calls) {
        const { id, title } = NoteInput.parse(call.input);
        await transaction.insert(note).values({ ...first, id, title });
    }
}

/** Predict notes over some tables. */
function predicting(tables: readonly Table[], prediction = predict): Prediction {
    return new Prediction({
        tables: () => tables,
        predict: prediction,
        reads: () => [note[TABLE].sqlName],
    });
}

/** Build a call creating a note with a title, its key by default. */
function noteCall(key: string, title = key): Call {
    return {
        type: NOTE_TYPE,
        method: "create",
        release: RELEASE,
        edition: 1,
        input: { id: key, title },
    };
}

/** A complete page of a source's changes. */
function page(
    sequence: number,
    rows: readonly { readonly id: string; readonly title: string }[],
    options: { readonly reset?: boolean; readonly mutations?: readonly string[] } = {},
): Page {
    return {
        reset: options.reset ?? false,
        complete: true,
        changes: rows.map((row) => ({
            table: note[TABLE].sqlName,
            operation: "insert" as const,
            row: note[TABLE].encode({ ...first, ...row }),
        })),
        ...(options.mutations === undefined ? {} : { mutations: [...options.mutations] }),
        position: { log: LOG, epoch: EPOCH, sequence },
    };
}

/** The failure a server rejects a mutation with. */
const FORBIDDEN = {
    code: "FORBIDDEN",
    reason: "PERMISSION_DENIED",
    domain: "@destack/access",
    message: "forbidden",
} as const;

/** Record a push's outcomes: the first mutation executed at a sequence, the second rejected. */
async function pushed(
    client: DatabaseConnection,
    prediction: Prediction,
    sequence: number,
): Promise<void> {
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence }),
        { constraints: "deferred" },
    );
    await client.transaction(async (transaction) => {
        await prediction.reject(transaction, IDS[1], FORBIDDEN);
        await prediction.rebase(transaction, async () => {}, { reason: "rejection" });
    });
}

test("rebase predicted mutations", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const titles = async () =>
        (await client.select().from(note).orderBy(asc(note.id))).map((row) => [row.id, row.title]);
    const outcomes = async () =>
        Promise.all(IDS.map(async (id) => found(await prediction.outcomes(client, [id]), id).kind));
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);

    // predict three notes
    for (const [id, created] of zip(IDS, NOTES)) {
        const input = { id: created, title: "Local" };
        await prediction.predict(client, id, "tab-1", async (transaction) => {
            const calls = [
                { type: NOTE_TYPE, method: "create", release: RELEASE, edition: 1, input },
            ];
            await predict(transaction, { id, calls });

            return { kind: "add", calls, result: undefined };
        });
    }
    expect(await titles()).toEqual([
        ["a", "Local"],
        ["b", "Local"],
        ["c", "Local"],
    ]);
    expect((await prediction.pending(client)).map((entry) => entry.id)).toEqual([...IDS]);

    // drop the rejected prediction and replace the executed one once a page arrives at it
    await pushed(client, prediction, 2);
    await replicate(notes, client, [page(2, [{ id: "a", title: "Server" }])], prediction);
    expect(await titles()).toEqual([
        ["a", "Server"],
        ["c", "Local"],
    ]);
    expect(await outcomes()).toEqual(["settled", "rejected", "queued"]);
    expect((await prediction.outcomes(client, [IDS[1]])).get(IDS[1])).toEqual({
        kind: "rejected",
        error: FORBIDDEN,
    });
    expect((await prediction.pending(client)).map((entry) => entry.id)).toEqual([IDS[2]]);

    // acknowledge a mutation and drop it once a snapshot has it
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[2], { log: LOG, epoch: EPOCH, sequence: 3 }),
        { constraints: "deferred" },
    );
    expect(await prediction.pending(client)).toEqual([]);
    await replicate(
        notes,
        client,
        [
            page(
                3,
                [
                    { id: "a", title: "Server" },
                    { id: "c", title: "Server" },
                ],
                { reset: true },
            ),
        ],
        prediction,
    );
    expect(await titles()).toEqual([
        ["a", "Server"],
        ["c", "Server"],
    ]);
    expect(await outcomes()).toEqual(["settled", "rejected", "settled"]);

    // list the refusal with its call and failure, then nothing once dismissed
    const following = new AbortController();
    const refusals = prediction.refusals(client, following.signal);
    const listed: readonly Refusal[] = (await refusals.next()).value ?? [];
    await prediction.dismiss(client, IDS[1]);
    const dismissed: readonly Refusal[] = (await refusals.next()).value ?? [];
    following.abort();
    expect([
        listed.map((refusal) => [refusal.id, refusal.calls.length, refusal.error.code]),
        dismissed,
    ]).toEqual([[[IDS[1], 1, "FORBIDDEN"]], []]);
    expect((await client.select({ id: mutation.id }).from(mutation)).length).toBe(0);
});

test("keep a prediction until every replica of its tables reflects it", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const tags = new Replica({ name: "tags", scope: "inbox", tables: [tag] });
    const titles = async () =>
        (await client.select().from(note).orderBy(asc(note.id))).map((row) => [row.id, row.title]);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await replicate(tags, client, [page(1, [], { reset: true })], prediction);

    // predict a note, executed at sequence 2
    const input = { id: "a", title: "Local" };
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        const calls = [{ type: NOTE_TYPE, method: "create", release: RELEASE, edition: 1, input }];
        await predict(transaction, { id: IDS[0], calls });

        return { kind: "add", calls, result: undefined };
    });
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence: 2 }),
        { constraints: "deferred" },
    );

    // keep it predicted past a page of a replica without its table
    await replicate(tags, client, [page(3, [])], prediction);
    const past = await titles();

    // drop it once the replica of its table reflects it
    await replicate(notes, client, [page(3, [{ id: "a", title: "Server" }])], prediction);
    expect({ past, reflected: await titles() }).toEqual({
        past: [["a", "Local"]],
        reflected: [["a", "Server"]],
    });
});

test("keep a confirmed prediction until another replica of its tables reflects it", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const queries = new Replica({ name: "queries", scope: "inbox", tables: [note] });
    const predicted = async () =>
        (await client.select({ id: mutation.id }).from(mutation)).map((row) => row.id);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await replicate(queries, client, [page(1, [], { reset: true })], prediction);

    // predict a note, executed at sequence 2
    const input = { id: "a", title: "Local" };
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        const calls = [{ type: NOTE_TYPE, method: "create", release: RELEASE, edition: 1, input }];
        await predict(transaction, { id: IDS[0], calls });

        return { kind: "add", calls, result: undefined };
    });
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence: 2 }),
        { constraints: "deferred" },
    );

    // keep it past one replica's confirming page while the other lags
    await replicate(notes, client, [page(2, [{ id: "a", title: "Local" }])], prediction);
    const lagging = await predicted();

    // drop it once the other replica reflects it too
    await replicate(queries, client, [page(2, [{ id: "a", title: "Local" }])], prediction);
    expect({ lagging, reflected: await predicted() }).toEqual({
        lagging: [IDS[0]],
        reflected: [],
    });
});

test("wait only for the replicas of the tables a mutation wrote at its home", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    const prediction = new Prediction({
        tables: () => [note, tag],
        predict: async () => {},
        reads: () => [note[TABLE].sqlName, tag[TABLE].sqlName],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const tags = new Replica({ name: "tags", scope: "inbox", tables: [tag] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await replicate(tags, client, [page(1, [], { reset: true })], prediction);

    // run a call the device cannot predict, which writes a note alone at its home
    const calls = [noteCall("a")];
    await prediction.predict(client, IDS[0], "tab-1", async () => ({
        kind: "add",
        calls,
        result: undefined,
    }));
    await prediction.next(client, new AbortController().signal);
    const execution = { log: LOG, epoch: EPOCH, sequence: 2, tables: [note[TABLE].sqlName] };
    const isReflected = await client.transaction(
        (transaction) => prediction.acknowledge(transaction, IDS[0], execution),
        { constraints: "deferred" },
    );

    // drop it once the notes reflect it, as the tags stand where they were
    await replicate(notes, client, [page(2, [{ id: "a", title: "Server" }])], prediction);
    const left = await client.select({ id: mutation.id }).from(mutation);
    expect({ isReflected, left }).toEqual({ isReflected: false, left: [] });
});

test("drop a prediction past a replica of its tables on another log", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const elsewhere = new Replica({ name: "elsewhere", scope: "archive", tables: [note] });
    const titles = async () =>
        (await client.select().from(note).orderBy(asc(note.id))).map((row) => [row.id, row.title]);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await replicate(
        elsewhere,
        client,
        [
            {
                ...page(1, [], { reset: true }),
                position: { log: OTHER_LOG, epoch: EPOCH, sequence: 1 },
            },
        ],
        prediction,
    );

    // predict a note, executed at sequence 2 of the first log
    const input = { id: "a", title: "Local" };
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        const calls = [{ type: NOTE_TYPE, method: "create", release: RELEASE, edition: 1, input }];
        await predict(transaction, { id: IDS[0], calls });

        return { kind: "add", calls, result: undefined };
    });
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence: 2 }),
        { constraints: "deferred" },
    );

    // drop it once the replica of its log reflects it, the other log's replica far behind
    await replicate(notes, client, [page(2, [{ id: "a", title: "Server" }])], prediction);
    expect(await titles()).toEqual([["a", "Server"]]);
});

test("drop emptied groups", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // store one group of notes by title
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const titles: Omit<Query, "scopes"> = {
        table: note,
        aggregate: { groupBy: ["title"], values: { last: { function: "max", column: "id" } } },
    };
    await replicate(
        notes,
        client,
        [
            {
                ...page(1, [{ id: "a", title: "Server" }], { reset: true }),
                results: [
                    { query: "titles", group: { title: "Server" }, values: { last: "a" }, rows: 1 },
                ],
            },
        ],
        prediction,
    );

    // predict a retitle moving the group's only row
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        await transaction.update(note).set({ title: "Local" }).where(eq(note.id, "a"));

        return {
            kind: "add",
            calls: [
                {
                    type: NOTE_TYPE,
                    method: "update",
                    release: RELEASE,
                    edition: 1,
                    input: { id: "a" },
                },
            ],
            result: undefined,
        };
    });
    expect(await notes.results(client, "titles", titles, prediction)).toEqual([
        { group: { title: "Local" }, values: { last: "a" } },
    ]);
});

test("push unfollowed logs again", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // predict three notes
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    for (const [id, created] of zip(IDS, NOTES)) {
        await prediction.predict(client, id, "tab-1", async (transaction) => {
            const input = { id: created, title: "Local" };
            const calls = [
                { type: NOTE_TYPE, method: "create", release: RELEASE, edition: 1, input },
            ];
            await predict(transaction, { id, calls });

            return { kind: "add", calls, result: undefined };
        });
    }

    // acknowledge them on the source's log, on another log, and at an older epoch
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence: 2 }),
        { constraints: "deferred" },
    );
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[1], {
                log: OTHER_LOG,
                epoch: EPOCH,
                sequence: 2,
            }),
        { constraints: "deferred" },
    );
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[2], {
                log: LOG,
                epoch: "01996ab0-0000-7000-8000-000000000000",
                sequence: 2,
            }),
        { constraints: "deferred" },
    );

    // follow the other log in another replica, then push the older epoch's again on a snapshot
    const other = new Replica({ name: "notes", scope: "elsewhere", tables: [note] });
    const elsewhere = {
        ...page(1, [], { reset: true }),
        position: { log: OTHER_LOG, epoch: EPOCH, sequence: 1 },
    };
    await replicate(other, client, [elsewhere], prediction);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    expect((await prediction.pending(client)).map((entry) => entry.id)).toEqual([IDS[2]]);
});

test("compose into queued mutations", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    const titles = async () =>
        (await client.select().from(note).orderBy(asc(note.id))).map((row) => [row.id, row.title]);
    const offered: (string | undefined)[] = [];

    // create a note, then retitle it by composing into its creation, from a tab
    const write = (id: string, origin: string, key: string, title: string) =>
        prediction.predict(client, id, origin, async (transaction, latest) => {
            offered.push(latest?.id);

            // retitle a note the latest mutation creates
            if (latest !== undefined && latest.calls.some((call) => call.input["id"] === key)) {
                await transaction.update(note).set({ title }).where(eq(note.id, key));

                return { kind: "compose", calls: [noteCall(key, title)], result: undefined };
            }

            // create the note otherwise
            await predict(transaction, { id, calls: [noteCall(key, title)] });

            return { kind: "add", calls: [noteCall(key, title)], result: undefined };
        });
    await write(IDS[0], "tab-1", "a", "one");
    await write(IDS[1], "tab-1", "a", "two");
    expect(await prediction.pending(client)).toEqual([
        { id: IDS[0], origin: "tab-1", calls: [noteCall("a", "two")] },
    ]);
    expect(await titles()).toEqual([["a", "two"]]);

    // predict the composed calls again the same way
    await client.transaction(async (transaction) => {
        await prediction.rebase(transaction, async () => {}, { reason: "checkout" });
    });
    expect(await titles()).toEqual([["a", "two"]]);

    // offer nothing to another tab, and nothing once a push sent the mutation
    await write(IDS[2], "tab-2", "b", "other");
    expect((await prediction.send(client)).map((entry) => entry.id)).toEqual([IDS[0], IDS[2]]);
    await write("01996ab0-0000-7000-8000-00000000000d", "tab-1", "c", "three");
    expect(offered).toEqual([undefined, IDS[0], undefined, undefined]);
    expect((await prediction.pending(client)).map((entry) => entry.id)).toEqual([
        IDS[0],
        IDS[2],
        "01996ab0-0000-7000-8000-00000000000d",
    ]);
});

test("read and count pending mutations", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // predict three notes and a fourth on a branch
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note]);
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    const add = (id: string, key: string) =>
        prediction.predict(client, id, "tab-1", async (transaction) => {
            const calls = [
                {
                    type: NOTE_TYPE,
                    method: "create",
                    release: RELEASE,
                    edition: 1,
                    input: { id: key, title: "Local" },
                },
            ];
            await predict(transaction, { id, calls });

            return { kind: "add", calls, result: undefined };
        });
    for (const [id, created] of zip(IDS, NOTES)) {
        await add(id, created);
    }
    await prediction.checkout(client, "draft");
    await add(BRANCH_ID, "d");
    await prediction.checkout(client, undefined);
    const before = await prediction.inspect(client);
    const limited = (await prediction.pending(client, { limit: 2 })).map((entry) => entry.id);

    // drop the first once its page has it, reject the second, and acknowledge the third
    await pushed(client, prediction, 2);
    await replicate(notes, client, [page(2, [{ id: "a", title: "Server" }])], prediction);
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[2], { log: LOG, epoch: EPOCH, sequence: 3 }),
        { constraints: "deferred" },
    );

    // read the first pending ones up to the limit, and count the branch edit as pending
    expect({ limited, before, after: await prediction.inspect(client) }).toEqual({
        limited: [IDS[0], IDS[1]],
        before: { pending: [...IDS, BRANCH_ID], executed: 0, rejected: 0 },
        after: { pending: [BRANCH_ID], executed: 1, rejected: 1 },
    });
});

test("predict branch edits", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    // store a branch's rows in a list a page of tags announces
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    const server: Call[] = [];
    const prediction = new Prediction({
        tables: () => [note, tag],
        predict,
        reads: () => [note[TABLE].sqlName],
        branches: {
            tables: [tag[TABLE].sqlName],
            isOpen: async () => true,
            apply: (transaction, branch) => predict(transaction, { id: branch, calls: server }),
        },
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note, tag] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    const add = (id: string, key: string, isMainLine?: boolean) =>
        prediction.predict(
            client,
            id,
            "tab-1",
            async (transaction) => {
                await predict(transaction, { id, calls: [noteCall(key)] });

                return { kind: "add", calls: [noteCall(key)], result: undefined };
            },
            isMainLine === undefined ? {} : { isMainLine },
        );
    const titles = async () =>
        (await client.select({ title: note.title }).from(note).orderBy(asc(note.title))).map(
            (row) => row.title,
        );

    // write on the main line and edit a checked-out branch
    await add(IDS[0], "m");
    await prediction.checkout(client, "branch-1");
    await add(IDS[1], "c");
    const edited = await titles();

    // show the branch's rows under the edit once a page announces them
    server.push(noteCall("a"), noteCall("x"));
    const announced: Page = {
        reset: false,
        complete: true,
        changes: [
            {
                table: tag[TABLE].sqlName,
                operation: "insert",
                row: tag[TABLE].encode({ id: "t", scope: "inbox", name: "branch" }),
            },
        ],
        position: { log: LOG, epoch: EPOCH, sequence: 2 },
    };
    await replicate(notes, client, [announced], prediction);
    const received = await titles();

    // write on the main line below the branch and show only the main line
    await add(IDS[2], "n", true);
    const below = await titles();
    await prediction.checkout(client, undefined);
    expect({
        edited,
        received,
        below,
        main: await titles(),
        pending: await prediction.pending(client),
    }).toEqual({
        edited: ["c", "m"],
        received: ["a", "c", "m", "x"],
        below: ["a", "c", "m", "n", "x"],
        main: ["m", "n"],
        pending: [
            { id: IDS[0], origin: "tab-1", calls: [noteCall("m")] },
            { id: IDS[1], origin: "tab-1", calls: [noteCall("c")], branch: "branch-1" },
            { id: IDS[2], origin: "tab-1", calls: [noteCall("n")] },
        ],
    });
});

test("confirm a hundred creates in place without re-predicting", async () => {
    // set up a replica with a prediction tracking re-predict invocations
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    let repredicted = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        repredicted += 1;
        await predict(transaction, predicted);
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);

    // predict a hundred creates, then confirm each from its server page before push answers arrive
    const count = 100;
    const ids = Array.from(
        { length: count },
        (_, index) => `01996ab0-0000-7000-8000-${String(index + 1).padStart(12, "0")}`,
    );
    for (const [index, id] of ids.entries()) {
        const key = `n${String(index).padStart(3, "0")}`;
        await prediction.predict(client, id, "tab-1", async (transaction) => {
            await predict(transaction, { id, calls: [noteCall(key)] });

            return { kind: "add", calls: [noteCall(key)], result: undefined };
        });
    }
    const confirmedOrigins: ReadonlyMap<string, readonly string[]>[] = [];
    for (const [index, id] of ids.entries()) {
        const key = `n${String(index).padStart(3, "0")}`;
        const serverPage = page(index + 2, [{ id: key, title: key }], { mutations: [id] });
        const applied = notes.apply(client, [serverPage], {
            isHome: () => false,
            prediction,
            confirmed: (origins) => confirmedOrigins.push(origins),
        });
        while ((await applied.next()).done !== true) {
            // apply each page
        }
    }

    // verify zero re-predictions, late acknowledge is a no-op, and relay origins were notified
    await client.transaction((transaction) =>
        prediction.acknowledge(transaction, nth(ids, 0), { log: LOG, epoch: EPOCH, sequence: 2 }),
    );
    const rows = await client.select({ id: note.id }).from(note);
    expect({
        repredicted,
        rows: rows.length,
        pending: await prediction.pending(client),
        layers: await prediction.layers(client),
        relayed: confirmedOrigins.length,
    }).toEqual({
        repredicted: 0,
        rows: count,
        pending: [],
        layers: [],
        relayed: count,
    });
});

test("rebase diverged pages and keep cross-replica rows while another replica lags", async () => {
    // set up two replicas covering separate tables
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    let repredicted = 0;
    const prediction = new Prediction({
        tables: () => [note, tag],
        predict: async (transaction, predicted) => {
            repredicted += 1;
            for (const call of predicted.calls) {
                const { id, title } = NoteInput.parse(call.input);
                await transaction.insert(note).values({ ...first, id, title });
                if (id === "cross") {
                    await transaction
                        .insert(tag)
                        .values({ id: "t-cross", scope: "inbox", name: title });
                }
            }
        },
        reads: () => [note[TABLE].sqlName, tag[TABLE].sqlName],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const tags = new Replica({ name: "tags", scope: "inbox", tables: [tag] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await replicate(
        tags,
        client,
        [
            {
                reset: true,
                complete: true,
                changes: [],
                position: { log: LOG, epoch: EPOCH, sequence: 1 },
            },
        ],
        prediction,
    );

    // predict a diverged mutation and a cross-replica mutation above it
    for (const [id, key] of [
        [IDS[0], "div"],
        [IDS[1], "cross"],
    ] as const) {
        await prediction.predict(client, id, "tab-1", async (transaction) => {
            await transaction.insert(note).values({ ...first, id: key, title: key });
            if (key === "cross") {
                await transaction.insert(tag).values({ id: "t-cross", scope: "inbox", name: key });
            }

            return { kind: "add", calls: [noteCall(key)], result: undefined };
        });
    }

    // deliver a diverged server row for the first mutation: must rebase to the server title
    await replicate(
        notes,
        client,
        [page(2, [{ id: "div", title: "server-div" }], { mutations: [IDS[0]] })],
        prediction,
    );
    const afterDiverged = {
        notes: await client
            .select({ id: note.id, title: note.title })
            .from(note)
            .orderBy(asc(note.id)),
        repredicted,
    };

    // deliver only the note part of the cross-replica mutation while tags replica lags at seq 1
    repredicted = 0;
    await replicate(
        notes,
        client,
        [page(3, [{ id: "cross", title: "cross" }], { mutations: [IDS[1]] })],
        prediction,
    );
    const whileLagging = {
        tags: await client.select({ id: tag.id }).from(tag),
        layers: await prediction.layers(client),
        repredicted,
    };

    // deliver an unrelated note update: must not re-run predict on cross
    await replicate(notes, client, [page(4, [{ id: "other", title: "other" }])], prediction);
    const afterUnrelated = {
        tags: await client.select({ id: tag.id }).from(tag),
        repredicted,
    };

    // catch up the tags replica to seq 3: cross-replica mutation now drops completely
    await replicate(
        tags,
        client,
        [
            {
                reset: false,
                complete: true,
                changes: [
                    {
                        table: tag[TABLE].sqlName,
                        operation: "insert",
                        row: tag[TABLE].encode({ id: "t-cross", scope: "inbox", name: "cross" }),
                    },
                ],
                mutations: [IDS[1]],
                position: { log: LOG, epoch: EPOCH, sequence: 3 },
            },
        ],
        prediction,
    );
    expect({
        afterDiverged,
        whileLagging,
        afterUnrelated,
        pending: await prediction.pending(client),
        layers: await prediction.layers(client),
    }).toEqual({
        afterDiverged: {
            notes: [
                { id: "cross", title: "cross" },
                { id: "div", title: "server-div" },
            ],
            repredicted: 1,
        },
        whileLagging: {
            tags: [{ id: "t-cross" }],
            layers: [[tag[TABLE].sqlName]],
            repredicted: 0,
        },
        afterUnrelated: {
            tags: [{ id: "t-cross" }],
            repredicted: 0,
        },
        pending: [],
        layers: [],
    });
});

test("rebase beside a prediction of a missing table", async () => {
    // predict a tag
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const earlier = predicting([note, tag]);
    await replicate(notes, client, [page(1, [], { reset: true })], earlier);
    await earlier.predict(client, IDS[0], "tab-1", async (transaction) => {
        await transaction.insert(tag).values({ id: "a", scope: "inbox", name: "Local" });

        return { kind: "add", calls: [noteCall("a")], result: undefined };
    });

    // predict a note without the tag's table, then take a page with another note
    const prediction = predicting([note]);
    await prediction.predict(client, IDS[1], "tab-1", async (transaction) => {
        const calls = [noteCall("b", "Local")];
        await predict(transaction, { id: IDS[1], calls });

        return { kind: "add", calls, result: undefined };
    });
    await replicate(notes, client, [page(2, [{ id: "c", title: "Server" }])], prediction);

    // expect both predictions
    expect({
        notes: await client.select({ id: note.id }).from(note).orderBy(asc(note.id)),
        tags: await client.select({ id: tag.id, name: tag.name }).from(tag),
        pending: (await prediction.pending(client)).map((entry) => entry.id),
    }).toEqual({
        notes: [{ id: "b" }, { id: "c" }],
        tags: [{ id: "a", name: "Local" }],
        pending: [IDS[0], IDS[1]],
    });
});

test("settle a mutation that writes a followed table and an unfollowed table", async () => {
    // follow only notes, not tags
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, tag, ...replicaTables, ...predictionTables],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const prediction = new Prediction({
        tables: () => [note, tag],
        predict: async () => {},
        reads: () => [note[TABLE].sqlName, tag[TABLE].sqlName],
    });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);

    // predict one mutation writing both the followed note table and the unfollowed tag table
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        await transaction.insert(note).values({ ...first, id: "mixed", title: "mixed" });
        await transaction.insert(tag).values({ id: "t-mixed", scope: "inbox", name: "mixed" });

        return { kind: "add", calls: [noteCall("mixed")], result: undefined };
    });

    // deliver the note page carrying the mutation id: must settle cleanly without orphaning the unfollowed tag
    await replicate(
        notes,
        client,
        [page(2, [{ id: "mixed", title: "mixed" }], { mutations: [IDS[0]] })],
        prediction,
    );
    expect({
        notes: await client.select({ id: note.id, title: note.title }).from(note),
        tags: await client.select({ id: tag.id }).from(tag),
        pending: await prediction.pending(client),
        layers: await prediction.layers(client),
    }).toEqual({
        notes: [{ id: "mixed", title: "mixed" }],
        tags: [],
        pending: [],
        layers: [],
    });
});

test.for([
    ["one page", PAGE_BYTES],
    ["a page for each item", 1],
] as const)("drop the committed mutations of a snapshot in %s", async ([, limit]) => {
    // predict two offline inserts before a snapshot carrying the first mutation arrives
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const prediction = predicting([note]);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    for (const [index, id] of [
        [0, "first"],
        [1, "second"],
    ] as const) {
        await prediction.predict(client, IDS[index], "tab-1", async (transaction) => {
            await transaction.insert(note).values({ ...first, id, title: id });

            return { kind: "add", calls: [noteCall(id)], result: undefined };
        });
    }

    // deliver a reset snapshot containing the first mutation's row and listing its id before push returns
    await replicate(
        notes,
        client,
        Array.from(
            Page.split(
                page(5, [{ id: "first", title: "first" }], { reset: true, mutations: [IDS[0]] }),
                limit,
            ),
        ),
        prediction,
    );

    // drop the committed mutation without hitting a unique violation and keep the second predicted
    expect({
        notes: (await client.select({ id: note.id, title: note.title }).from(note)).toSorted(
            (left, right) => left.id.localeCompare(right.id),
        ),
        pending: (await prediction.pending(client)).map((entry) => entry.id),
        layers: (await prediction.layers(client)).length,
    }).toEqual({
        notes: [
            { id: "first", title: "first" },
            { id: "second", title: "second" },
        ],
        pending: [IDS[1]],
        layers: 1,
    });
});

test("wait for a mutation of a run that a snapshot replaces", async () => {
    // predict a note
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const prediction = predicting([note]);
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        await transaction.insert(note).values({ ...first, id: "first", title: "first" });

        return { kind: "add", calls: [noteCall("first")], result: undefined };
    });

    // confirm it in a run that never completes, then send a snapshot without it
    const started = { ...page(3, [], { mutations: [IDS[0]] }), complete: false };
    await replicate(notes, client, [started, page(2, [], { reset: true })], prediction);

    // expect the note and its mutation to wait still
    expect({
        notes: await client.select({ id: note.id }).from(note),
        pending: (await prediction.pending(client)).map((entry) => entry.id),
    }).toEqual({ notes: [{ id: "first" }], pending: [IDS[0]] });
});

test("confirm in place a page whose rows differ when no higher layer reads its tables", async () => {
    // predict an update the server changes, adding a note of its own
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    let repredicted = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        repredicted += 1;
        await predict(transaction, predicted);
    });
    await replicate(
        notes,
        client,
        [page(1, [{ id: "a", title: "before" }], { reset: true })],
        prediction,
    );
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        await transaction.update(note).set({ title: "client-ts" }).where(eq(note.id, "a"));

        return { kind: "add", calls: [noteCall("a", "client-ts")], result: undefined };
    });

    // deliver the server's row with another title on the same key, beside its own note
    await replicate(
        notes,
        client,
        [
            page(
                2,
                [
                    { id: "a", title: "server-ts" },
                    { id: "b", title: "server" },
                ],
                { mutations: [IDS[0]] },
            ),
        ],
        prediction,
    );

    // converge to the server's rows in place
    expect({
        notes: await client
            .select({ id: note.id, title: note.title })
            .from(note)
            .orderBy(asc(note.id)),
        pending: await prediction.pending(client),
        layers: await prediction.layers(client),
        repredicted,
    }).toEqual({
        notes: [
            { id: "a", title: "server-ts" },
            { id: "b", title: "server" },
        ],
        pending: [],
        layers: [],
        repredicted: 0,
    });
});

/** Jobs whose source is a file, the one kind of this release. */
const job = defineTable(
    "job",
    {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        title: text("title").notNull(),
        source: json("source", schema.object({ kind: schema.enum(["file"]) })).notNull(),
    },
    { log: {} },
);

test("keep a row of a later kind while it has changes to send", async () => {
    // replicate a job and rename it
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({ simulation, tables: [job, ...replicaTables, ...predictionTables] });
    const rename = async (transaction: DatabaseConnection, { calls }: Mutation) => {
        for (const { input } of calls) {
            const { id, title } = NoteInput.parse(input);
            await transaction.update(job).set({ title }).where(eq(job.id, id));
        }
    };
    const prediction = predicting([job], rename);
    const jobs = new Replica({ name: "jobs", scope: "inbox", tables: [job] });
    const sent = (sequence: number, kind: string, title: string, reset = false): Page => ({
        reset,
        complete: true,
        changes: [
            {
                table: job[TABLE].sqlName,
                operation: "update",
                row: { id: "a", scope: "inbox", title, source: { kind } },
            },
        ],
        position: { log: LOG, epoch: EPOCH, sequence },
    });
    await replicate(jobs, client, [sent(1, "file", "Plan", true)], prediction);
    const calls = [noteCall("a", "Mine")];
    await prediction.predict(client, IDS[0], "tab-1", async (transaction) => {
        await rename(transaction, { id: IDS[0], calls });

        return { kind: "add", calls, result: undefined };
    });
    const read = async () => ({
        titles: (await client.select().from(job)).map(({ title }) => title),
        pending: (await prediction.pending(client)).map((each) => each.calls),
        gaps: (await jobs.inspect(client)).gaps,
    });

    // turn it into a later kind by a change, and by a snapshot
    await replicate(jobs, client, [sent(2, "web", "Plan")], prediction);
    const changed = await read();
    await replicate(jobs, client, [sent(3, "web", "Plan", true)], prediction);
    const snapshot = await read();

    // execute the change at the home
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, IDS[0], { log: LOG, epoch: EPOCH, sequence: 4 }),
        { constraints: "deferred" },
    );
    await replicate(jobs, client, [sent(4, "web", "Mine")], prediction);
    const waiting = { titles: ["Mine"], pending: [calls], gaps: 1 };
    expect({ changed, snapshot, executed: await read() }).toEqual({
        changed: waiting,
        snapshot: waiting,
        executed: { titles: [], pending: [], gaps: 1 },
    });
});
