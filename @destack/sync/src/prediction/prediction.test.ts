import { expect, test } from "@destack/test";
import { asc, eq, TABLE, type Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Replica } from "../replica/replica.ts";
import { replicaTables } from "../replica/table.ts";
import type { Page } from "../query/page.ts";
import type { Query } from "../query/query.ts";
import { first, note, open, replicate, tag, START } from "../test/fixture.ts";
import type { Call, Mutation } from "../call/index.ts";
import { Prediction } from "./prediction.ts";
import { mutation, predictionTables, type Refusal } from "./table.ts";
import { schema, found, present, zip } from "@destack/schema";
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

/** Predict a mutation by appending a mark to each named note's title. */
async function increment(transaction: DatabaseConnection, predicted: Mutation): Promise<void> {
    for (const call of predicted.calls) {
        const { id } = NoteInput.parse(call.input);
        const [row] = await transaction.select().from(note).where(eq(note.id, id));
        const title = `${present(row, `note '${id}'`).title}+`;
        await transaction.update(note).set({ title }).where(eq(note.id, id));
    }
}

/** Predict notes over some tables. */
function predicting(tables: readonly Table[], prediction = predict): Prediction {
    return new Prediction({ tables, predict: prediction, reads: () => [note[TABLE].sqlName] });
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
    options: { readonly reset?: boolean } = {},
): Page {
    return {
        reset: options.reset ?? false,
        complete: true,
        changes: rows.map((row) => ({
            table: note[TABLE].sqlName,
            operation: "insert" as const,
            row: note[TABLE].encode({ ...first, ...row }),
        })),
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
        await transaction.log.asReplica(() => prediction.revert(transaction));
        await prediction.replay(transaction);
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
        await prediction.add(client, id, "tab-1", async (transaction) => {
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

test("drop exact confirmations without predicting again", async () => {
    // expect every note and no layer left, predicting nothing again at either size and in either order
    expect({
        fifty: await confirmCreates(50, "acknowledged"),
        hundred: await confirmCreates(100, "acknowledged"),
        paged: await confirmCreates(100, "paged"),
    }).toEqual({
        fifty: { replays: 0, notes: 50, layers: 0 },
        hundred: { replays: 0, notes: 100, layers: 0 },
        paged: { replays: 0, notes: 100, layers: 0 },
    });
});

test("rebase a confirmation beside a row a pending layer reads", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    let replays = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        replays += 1;
        await predict(transaction, predicted);
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);

    // predict two notes, acknowledge the first, and confirm it beside another person's note
    await addNote(client, prediction, IDS[0], noteCall("a", "Local"));
    await addNote(client, prediction, IDS[1], noteCall("b", "Local"));
    await acknowledge(client, prediction, IDS[0], 2);
    await replicate(
        notes,
        client,
        [
            page(2, [
                { id: "a", title: "Local" },
                { id: "z", title: "Server" },
            ]),
        ],
        prediction,
    );

    // predict the pending note again over the other note
    const titles = (await client.select().from(note).orderBy(asc(note.id))).map((row) => [
        row.id,
        row.title,
    ]);
    expect({ replays, titles }).toEqual({
        replays: 1,
        titles: [
            ["a", "Local"],
            ["b", "Local"],
            ["z", "Server"],
        ],
    });
});

test("predict an executed increment no more once a replica of its table reflects it", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    let replays = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        replays += 1;
        await increment(transaction, predicted);
    });
    const inbox = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const archive = new Replica({ name: "archived", scope: "archive", tables: [note] });
    const titles = async () =>
        (await client.select().from(note).orderBy(asc(note.id))).map((row) => [row.id, row.title]);
    await replicate(
        inbox,
        client,
        [page(1, [{ id: "a", title: "0" }], { reset: true })],
        prediction,
    );
    await replicate(archive, client, [page(1, [], { reset: true })], prediction);

    // increment the note, executed at sequence 2
    const call = { ...noteCall("a"), method: "increment" };
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
        await increment(transaction, { id: IDS[0], calls: [call] });

        return { kind: "add", calls: [call], result: undefined };
    });
    await acknowledge(client, prediction, IDS[0], 2);

    // reflect it in the inbox while the archive lags, then predict the stack again
    await replicate(inbox, client, [page(2, [{ id: "a", title: "0+" }])], prediction);
    const reflected = await titles();
    await client.transaction(async (transaction) => {
        await transaction.log.asReplica(() => prediction.revert(transaction));
        await prediction.replay(transaction);
    });

    // expect the increment once, kept until the archive reflects it too
    expect({
        reflected,
        replayed: await titles(),
        replays,
        state: found(await prediction.outcomes(client, [IDS[0]]), IDS[0]).kind,
    }).toEqual({
        reflected: [["a", "0+"]],
        replayed: [["a", "0+"]],
        replays: 0,
        state: "executed",
    });
});

test("settle an increment its page completes before the push answers", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    let replays = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        replays += 1;
        await increment(transaction, predicted);
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    const title = async () =>
        (await client.select().from(note).where(eq(note.id, "a"))).map((row) => row.title);
    await replicate(
        notes,
        client,
        [page(1, [{ id: "a", title: "0" }], { reset: true })],
        prediction,
    );

    // increment the note
    const call = { ...noteCall("a"), method: "increment" };
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
        await increment(transaction, { id: IDS[0], calls: [call] });

        return { kind: "add", calls: [call], result: undefined };
    });
    const predicted = await title();
    replays = 0;

    // receive the page listing the increment, then the push's answer
    const completing = { ...page(2, [{ id: "a", title: "0+" }]), mutations: [IDS[0]] };
    await replicate(notes, client, [completing], prediction);
    const paged = await title();
    const located = found(await prediction.outcomes(client, [IDS[0]]), IDS[0]).kind;
    await acknowledge(client, prediction, IDS[0], 2);

    // expect one increment at every step, never predicted again, ended by the answer
    expect({
        predicted,
        paged,
        answered: await title(),
        replays,
        states: [located, found(await prediction.outcomes(client, [IDS[0]]), IDS[0]).kind],
    }).toEqual({
        predicted: ["0+"],
        paged: ["0+"],
        answered: ["0+"],
        replays: 0,
        states: ["queued", "settled"],
    });
});

test("predict an increment until every replica including its row reflects it", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    const prediction = predicting([note], increment);
    const openNotes = new Replica({ name: "open", scope: "inbox", tables: [note] });
    const allNotes = new Replica({ name: "all", scope: "inbox", tables: [note] });
    const title = async () =>
        (await client.select().from(note).where(eq(note.id, "a"))).map((row) => row.title);
    await replicate(
        openNotes,
        client,
        [page(1, [{ id: "a", title: "0" }], { reset: true })],
        prediction,
    );
    await replicate(
        allNotes,
        client,
        [page(1, [{ id: "a", title: "0" }], { reset: true })],
        prediction,
    );

    // increment the note, executed at sequence 3
    const call = { ...noteCall("a"), method: "increment" };
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
        await increment(transaction, { id: IDS[0], calls: [call] });

        return { kind: "add", calls: [call], result: undefined };
    });
    const added = await title();
    await acknowledge(client, prediction, IDS[0], 3);

    // let the note leave the open replica at 3, while the replica of all notes lags
    const left: Page = {
        reset: false,
        complete: true,
        changes: [{ table: note[TABLE].sqlName, operation: "delete", row: { id: "a" } }],
        position: { log: LOG, epoch: EPOCH, sequence: 3 },
    };
    await replicate(openNotes, client, [left], prediction);
    const leaving = await title();

    // bring the older note back through the lagging replica, then predict the stack again
    await replicate(allNotes, client, [page(2, [{ id: "a", title: "0" }])], prediction);
    const lagging = await title();
    await client.transaction(async (transaction) => {
        await transaction.log.asReplica(() => prediction.revert(transaction));
        await prediction.replay(transaction);
    });
    const replayed = await title();

    // settle it once the replica of allNotes notes reaches it
    await replicate(allNotes, client, [page(3, [{ id: "a", title: "0+" }])], prediction);
    expect({
        added,
        leaving,
        lagging,
        replayed,
        reached: await title(),
        state: found(await prediction.outcomes(client, [IDS[0]]), IDS[0]).kind,
    }).toEqual({
        added: ["0+"],
        leaving: ["0+"],
        lagging: ["0+"],
        replayed: ["0+"],
        reached: ["0+"],
        state: "settled",
    });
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
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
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
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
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
    await prediction.add(client, IDS[0], "tab-1", async (transaction) => {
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
        await prediction.add(client, id, "tab-1", async (transaction) => {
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
        prediction.add(client, id, origin, async (transaction, latest) => {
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
        await transaction.log.asReplica(() => prediction.revert(transaction));
        await prediction.replay(transaction);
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
        prediction.add(client, id, "tab-1", async (transaction) => {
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
        tables: [note, tag],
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
        prediction.add(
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

/** Build the request identifier of a mutation by its index. */
function requestId(index: number): string {
    return `01996ab0-0000-7000-8000-${(0x1000 + index).toString(16).padStart(12, "0")}`;
}

/** Predict one call as a queued mutation. */
async function addNote(
    client: DatabaseConnection,
    prediction: Prediction,
    id: string,
    call: Call,
): Promise<void> {
    await prediction.add(client, id, "tab-1", async (transaction) => {
        await predict(transaction, { id, calls: [call] });

        return { kind: "add", calls: [call], result: undefined };
    });
}

/** Acknowledge a mutation executed at a sequence of the source log. */
async function acknowledge(
    client: DatabaseConnection,
    prediction: Prediction,
    id: string,
    sequence: number,
): Promise<void> {
    await client.transaction(
        (transaction) =>
            prediction.acknowledge(transaction, id, { log: LOG, epoch: EPOCH, sequence }),
        { constraints: "deferred" },
    );
}

/** Confirm a run of creates with one page each, pulled one at a time, and count what replays. */
async function confirmCreates(count: number, order: "acknowledged" | "paged") {
    // predict the notes over an empty replica
    const simulation = testSimulation({ seed: 1, start: START });
    const client = await open({
        simulation,
        tables: [note, ...replicaTables, ...predictionTables],
    });
    let replays = 0;
    const prediction = predicting([note], async (transaction, predicted) => {
        replays += 1;
        await predict(transaction, predicted);
    });
    const notes = new Replica({ name: "notes", scope: "inbox", tables: [note] });
    await replicate(notes, client, [page(1, [], { reset: true })], prediction);
    const ids = Array.from({ length: count }, (_, index) => requestId(index));
    for (const [index, id] of ids.entries()) {
        await addNote(client, prediction, id, noteCall(`n${index}`, "Local"));
    }

    // acknowledge the mutations before their pages, or after them
    const acknowledgeAll = async () => {
        for (const [index, id] of ids.entries()) {
            await acknowledge(client, prediction, id, index + 2);
        }
    };
    if (order === "acknowledged") {
        await acknowledgeAll();
    }
    const pages = async function* () {
        for (const index of ids.keys()) {
            await Promise.resolve();
            yield page(index + 2, [{ id: `n${index}`, title: "Local" }]);
        }
    };
    const applied = notes.apply(client, pages(), { prediction });
    while ((await applied.next()).done !== true) {
        // apply each page in order
    }
    if (order === "paged") {
        await acknowledgeAll();
    }

    return {
        replays,
        notes: (await client.select().from(note)).length,
        layers: (await prediction.layers(client)).length,
    };
}
