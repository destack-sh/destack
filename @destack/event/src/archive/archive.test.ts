import { TEST_START } from "@destack/test/world";
import { TestDatabase } from "@destack/db/test";
import {
    blobPackTable,
    blobTable,
    eq,
    Composite,
    defineTable,
    Filter,
    sql,
    TABLE,
    text,
    type JsonCondition,
} from "@destack/db";
import { PackageVersion } from "@destack/package";
import { nth, present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { DeletedSegment, EventArchive } from "./archive.ts";
import { eventSegment } from "./catalog.ts";
import {
    EventKind,
    eventColumns,
    type EventCursor,
    type EventFilter,
    type EventOrder,
    Histogram,
    OUT_OF_ORDER_MILLISECONDS,
    type Series,
} from "../index.ts";
import { TestEventStore, testKind } from "../test/index.ts";
import { eventTables } from "../stack/db.ts";

/** The package declaring the test kinds. */
const meters = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-000000000301",
    name: "@example/meters",
    version: "2026.10.0",
});

/** A minute, in milliseconds. */
const MINUTE = 60_000;

/** A day, in milliseconds. */
const DAY = 24 * 60 * MINUTE;

/** The description of a space's meter readings, stored exactly once. */
const READING = {
    package: meters,
    name: "reading",
    keys: schema.object({
        meter: schema.string(),
        resource: schema.string(),
        value: schema.number(),
    }),
    data: schema.object({ unit: schema.string(), note: schema.string().exactOptional() }),
    delivery: "exactly-once",
} as const;

/** Readings of meters, flushed at three rows and retained a day. */
const reading = testKind({
    ...READING,
    policy: { flush: { maxAge: 60 * MINUTE, maxRows: 3 }, retention: DAY },
});

/** Calls of a space, locked, the caller's address sealed. */
const call = testKind({
    package: meters,
    name: "call",
    keys: schema.object({ actor: schema.string(), method: schema.string() }),
    data: schema.object({
        address: schema.sensitive(schema.string(), "personal").exactOptional(),
        token: schema.sensitive(schema.string()).exactOptional(),
    }),
    delivery: "exactly-once",
    policy: { flush: { maxAge: 60 * MINUTE, maxRows: 2 }, retention: 400 * DAY },
    isLocked: true,
    subject: ["actor"],
});

/** Locked calls with their hot events in the log. */
const loggedCall = testKind(
    {
        package: meters,
        name: "logged-call",
        keys: schema.object({ actor: schema.string(), method: schema.string() }),
        data: schema.object({
            address: schema.sensitive(schema.string(), "personal").exactOptional(),
            token: schema.sensitive(schema.string()).exactOptional(),
        }),
        delivery: "exactly-once",
        policy: { flush: { maxAge: 15 * MINUTE, maxRows: 2 }, retention: 400 * DAY },
        isLocked: true,
        subject: ["actor"],
    },
    [],
    "log",
);

/** Log lines of a space: stored at most once, their severity unknown for some. */
const line = testKind({
    package: meters,
    name: "line",
    keys: schema.object({ severity: schema.number().int().nullable() }),
    data: schema.object({ message: schema.string() }),
    delivery: "at-most-once",
    policy: { flush: { maxAge: 60 * MINUTE, maxRows: 100 }, retention: DAY },
});

/** The driver's failure writing a log line once its table is gone, by dialect. */
const MISSING_LINE_TABLE = {
    sqlite: { name: "SQLiteError", message: "no such table: main.example__meters__event_line" },
    postgresql: {
        name: "PostgresError",
        message: 'relation "example__meters__event_line" does not exist',
    },
};

/** Write the refusal of a missing field. */
function missing(name: string) {
    return ["BAD_REQUEST", "FIELD_INVALID", `field '${name}' is invalid: missing in 'reading'`];
}

/** Open events of some kinds, closed as the test finishes. */
async function open(kinds: readonly EventKind[] = [reading]) {
    const fixture = await TestEventStore.open(kinds);
    onTestFinished(() => fixture[Symbol.asyncDispose]());
    await fixture.simulation.jump(TEST_START);

    return fixture;
}

/** A reading of a meter some minutes after the start. */
function measured(id: string, minute: number, meter: string, value: number, note?: string) {
    return {
        scope: "space-1",
        id,
        time: (TEST_START + minute * MINUTE) * 1000,
        keys: { meter, resource: "/spaces/space-1", value },
        data: note === undefined ? { unit: "byte" } : { unit: "byte", note },
    };
}

/** Run past an event minute by the out-of-order window, where its events settle. */
async function pass(fixture: Pick<TestEventStore, "simulation">, minute: number): Promise<void> {
    await fixture.simulation.run(TEST_START + minute * MINUTE + OUT_OF_ORDER_MILLISECONDS + 1);
}

/** The microseconds some minutes after the start. */
function at(minute: number): number {
    return (TEST_START + minute * MINUTE) * 1000;
}

/** Build a reading of the bytes meter in a scope. */
function scopedReading(id: string, minute: number, scope: string) {
    return { ...measured(id, minute, "db.bytes", minute), scope };
}

/** Build a line of a severity, or of unknown severity. */
function severityLine(id: string, severity: number | null) {
    return { scope: "space-1", id, time: at(1), keys: { severity }, data: { message: id } };
}

/** Build a person's call carrying a personal address and a secret token. */
function personalCall(id: string, minute: number, actor: string) {
    return {
        scope: "space-1",
        id,
        time: at(minute),
        keys: { actor, method: "update" },
        data: { address: `${actor}@example.com`, token: "secret" },
    };
}

test("refuse locked kinds outside the lock classes", () => {
    // declare a locked kind retained a year, which no bucket lock class covers
    expect(() =>
        testKind({
            ...READING,
            policy: { flush: { maxAge: MINUTE, maxRows: 1 }, retention: 365 * DAY },
            isLocked: true,
        }),
    ).toThrow(
        new TypeError("event kind 'reading' is locked, so it must retain for '400 or 3650' days"),
    );
});

test("page events by condition", async () => {
    const { store } = await open();

    // append three readings of the scope and one of another scope
    await store.append(reading, [
        measured("c", 3, "db.bytes", 30),
        measured("a", 1, "db.bytes", 10),
        measured("b", 2, "bucket.bytes", 20),
        { ...measured("x", 1, "db.bytes", 1), scope: "space-2" },
    ]);

    // read the scope's database readings one per page, then every reading of at least 20
    const where = Filter.parse('meter = "db.bytes"');
    const first = await store.query(reading, { scopes: ["space-1"], where }, { limit: 1 });
    const second = await store.query(
        reading,
        { scopes: ["space-1"], where },
        first.cursor === undefined ? { limit: 1 } : { after: first.cursor, limit: 1 },
    );
    const large = await store.query(reading, {
        scopes: ["space-1"],
        where: Filter.parse("value >= 20"),
    });
    expect([
        first.events.map((event) => [event.id, event.keys.value]),
        second.events.map((event) => event.id),
        second.cursor,
        large.events.map((event) => event.id),
    ]).toEqual([[["a", 10]], ["c"], undefined, ["b", "c"]]);
});

test("store late registered kinds", async () => {
    // open readings, then migrate and register log lines as a later installation does
    const fixture = await open();
    const { store } = fixture;
    const before = store.has(line);
    await fixture.database.database.migrate(eventTables([line]), {
        scope: "test",
        manager: "database-01996ab0-0000-7000-8000-0000000000e1",
        packages: [meters.id],
    });
    store.register([line]);

    // append and read a line, and refuse a registration naming one kind twice
    await store.append(line, [
        { scope: "space-1", id: "l", time: at(1), keys: { severity: 3 }, data: { message: "up" } },
    ]);
    const read = await store.query(line, { scopes: ["space-1"] });
    expect({
        before,
        after: store.has(line),
        read: read.events.map((event) => [event.id, event.data.message]),
    }).toEqual({ before: false, after: true, read: [["l", "up"]] });
    expect(() => store.register([line, line])).toThrow(
        `event kind '${line.key}' is registered twice`,
    );
});

test("flush settled events", async () => {
    const fixture = await open();
    const { store, database } = fixture;

    // append three readings, flush them as the first turns an hour old, then append two that stay hot
    await store.append(
        reading,
        [1, 2, 3].map((minute) => measured(`r${String(minute)}`, minute, "db.bytes", minute)),
    );
    await fixture.simulation.run(TEST_START + 61 * MINUTE);
    await store.append(reading, [
        measured("r4", 58, "db.bytes", 4),
        measured("r5", 59, "db.bytes", 5),
    ]);
    const hot = await database.database.select({ id: reading.table.id }).from(reading.table);
    const segments = await database.database.select().from(eventSegment);

    // the readings read back across the segment and the hot rows by time range and condition
    const ranged = await store.query(reading, {
        scopes: ["space-1"],
        where: { time: { gte: at(2), lt: at(59) } },
    });
    const selected = await store.query(reading, {
        scopes: ["space-1"],
        where: Filter.parse("value != 4"),
    });

    // read one event back by its identity alone, flushed or hot, and none for an unknown one
    const gotten = await Promise.all(
        ["r2", "r5", "r9"].map((id) => store.get(reading, { scopes: ["space-1"], id })),
    );
    expect([
        hot.map((row) => row.id),
        segments.map((segment) => [segment.rows, segment.keys["meter"]]),
        ranged.events.map((event) => event.id),
        selected.events.map((event) => event.id),
        gotten.map((event) => event?.id),
    ]).toEqual([
        ["r4", "r5"],
        [[3, ["db.bytes"]]],
        ["r2", "r3", "r4"],
        ["r1", "r2", "r3", "r5"],
        ["r2", "r5", undefined],
    ]);
});

test("store events once", async () => {
    const fixture = await open();
    const { store, database } = fixture;

    // append three readings and flush them as the first turns an hour old, then append a fourth that stays hot
    await store.append(
        reading,
        [1, 2, 3].map((minute) => measured(`r${String(minute)}`, minute, "db.bytes", minute)),
    );
    await fixture.simulation.run(TEST_START + 61 * MINUTE);
    await store.append(reading, [measured("r4", 58, "db.bytes", 4)]);

    // repeat the hot fourth and the flushed first with other values
    const changed = await refusal(store.append(reading, [measured("r4", 58, "db.bytes", 99)]));
    const late = await refusal(store.append(reading, [measured("r1", 1, "db.bytes", 99)]));

    // repeat both unchanged in a transaction
    await database.database.transaction(async (transaction) => {
        await store.append(
            reading,
            [measured("r4", 58, "db.bytes", 4), measured("r1", 1, "db.bytes", 1)],
            transaction,
        );
    });

    // keep each reading once, the repeated ones unchanged
    const page = await store.query(reading, { scopes: ["space-1"] });
    const segments = await database.database.select().from(eventSegment);
    expect({
        changed,
        late,
        segments: segments.map((segment) => segment.rows),
        events: page.events.map((event) => [event.id, event.keys.value]),
    }).toEqual({
        changed: [
            "PRECONDITION_FAILED",
            "CONTENTS_BLOCKED",
            `cannot store event 'r4' of '${reading.key}': already stored with other contents`,
        ],
        late: [
            "PRECONDITION_FAILED",
            "CONTENTS_BLOCKED",
            `cannot store event 'r1' of '${reading.key}': already stored with other contents`,
        ],
        segments: [3],
        events: [
            ["r1", 1],
            ["r2", 2],
            ["r3", 3],
            ["r4", 4],
        ],
    });
});

test("flush by row cap", async () => {
    const fixture = await open();
    const { store, database } = fixture;

    // append five readings one at a time
    for (const minute of [1, 2, 3, 4, 5]) {
        await store.append(reading, [measured(`r${String(minute)}`, minute, "db.bytes", minute)]);
    }

    // keep them hot a minute before the first is an hour old, then flush them in segments of three
    const read = async () => ({
        hot: (await database.database.select({ id: reading.table.id }).from(reading.table))
            .map((row) => row.id)
            .toSorted(),
        segments: (
            await database.database.select().from(eventSegment).orderBy(eventSegment.from)
        ).map((segment) => segment.rows),
    });
    await fixture.simulation.run(TEST_START + 60 * MINUTE);
    const before = await read();
    await fixture.simulation.run(TEST_START + 61 * MINUTE);
    expect([before, await read()]).toEqual([
        { hot: ["r1", "r2", "r3", "r4", "r5"], segments: [] },
        { hot: [], segments: [3, 2] },
    ]);
});

test("read several scopes", async () => {
    const fixture = await open();
    const { store } = fixture;

    // flush three readings of the space, leave one hot, and add two of the organization
    await store.append(reading, [
        scopedReading("w1", 1, "space-2"),
        scopedReading("w2", 3, "space-2"),
        scopedReading("w3", 5, "space-2"),
    ]);
    await fixture.simulation.idle();
    await store.append(reading, [
        scopedReading("w4", 6, "space-2"),
        scopedReading("o1", 2, "organization-1"),
        scopedReading("o2", 4, "organization-1"),
    ]);

    // read only the organization, and with the space within it
    const ids = async (scopes: readonly [string, ...string[]]) =>
        (await store.query(reading, { scopes })).events.map((event) => [event.scope, event.id]);
    expect([await ids(["organization-1"]), await ids(["organization-1", "space-2"])]).toEqual([
        [
            ["organization-1", "o1"],
            ["organization-1", "o2"],
        ],
        [
            ["space-2", "w1"],
            ["organization-1", "o1"],
            ["space-2", "w2"],
            ["organization-1", "o2"],
            ["space-2", "w3"],
            ["space-2", "w4"],
        ],
    ]);
});

/** Messages of a package, their text searched. */
const message = testKind(
    {
        package: meters,
        name: "message",
        keys: schema.object({ text: schema.string() }),
        data: schema.object({}),
        delivery: "exactly-once",
        policy: { flush: { maxAge: 60 * MINUTE, maxRows: 2 }, retention: DAY },
    },
    ["text"],
);

test("search hot and flushed events", async () => {
    const fixture = await open([message]);
    const { store } = fixture;

    // flush two messages and leave one hot
    const said = (id: string, minute: number, words: string) => ({
        scope: "space-1",
        id,
        time: at(minute),
        keys: { text: words },
        data: {},
    });
    await store.append(message, [said("a", 1, "Request timed out"), said("b", 2, "Cache warmed")]);
    await fixture.simulation.idle();
    await store.append(message, [said("c", 3, "Retry timeout reached")]);

    // search both alone and beside a condition, and for words no segment has
    const found = async (where: JsonCondition) =>
        (await store.query(message, { scopes: ["space-1"], where })).events.map(
            (event) => event.id,
        );
    expect({
        timed: await found({ SEARCH: "time" }),
        timedOut: await found({ SEARCH: "timed out" }),
        recent: await found({ AND: [{ SEARCH: "time" }, { time: { gte: at(3) } }] }),
        cache: await found({ SEARCH: "cach" }),
        none: await found({ SEARCH: "zebra" }),
    }).toEqual({
        timed: ["a", "c"],
        timedOut: ["a"],
        recent: ["c"],
        cache: ["b"],
        none: [],
    });
});

test("collect uncatalogued segment blobs", async () => {
    const fixture = await open();
    const { store, blobs, database } = fixture;

    // flush a segment, then leave an uncatalogued blob as a crashed write would
    await store.append(
        reading,
        [1, 2, 3].map((minute) => measured(`r${String(minute)}`, minute, "db.bytes", minute)),
    );
    await fixture.simulation.run(TEST_START + 61 * MINUTE);
    await blobs.writeJson("lost");

    // past its write lease and the grace, keep only the catalogued segment's blob
    await fixture.simulation.run(TEST_START + 181 * MINUTE);
    const catalogued = await database.database.select().from(eventSegment);
    const stored = await database.database.select({ digest: blobTable.digest }).from(blobTable);
    expect(stored.map((blob) => blob.digest)).toEqual(catalogued.map((segment) => segment.digest));
});

test("fold measures", async () => {
    const fixture = await open();
    const { store } = fixture;

    // flush three readings and leave three hot, across two ten-minute steps
    await store.append(reading, [
        measured("a", 1, "db.bytes", 10),
        measured("b", 2, "bucket.bytes", 5),
        measured("c", 3, "db.bytes", 20),
    ]);
    await fixture.simulation.idle();
    await store.append(reading, [
        measured("d", 11, "bucket.bytes", 7),
        measured("e", 12, "db.bytes", 30),
        measured("f", 13, "db.bytes", 40),
    ]);

    // fold by meter in ten-minute steps, and count everything in one step
    const fold = async (name: "sum" | "average" | "min" | "max" | "last") =>
        (
            await store.series(
                reading,
                { scopes: ["space-1"] },
                { measure: "value", fold: name, group: ["meter"], step: 10 * MINUTE },
            )
        )
            .toSorted((left, right) =>
                String(left.group["meter"]).localeCompare(String(right.group["meter"])),
            )
            .map((series) => [
                series.group["meter"],
                series.steps.map((step) => [step.start, step.value, step.events]),
            ]);
    const counted = await store.series(
        reading,
        { scopes: ["space-1"], where: { time: { gte: at(0) } } },
        { fold: "count" },
    );
    const byScope = await store.series(
        reading,
        { scopes: ["space-1"] },
        { fold: "count", group: ["scope"] },
    );

    // count every event of the scope in one group, hot and flushed alike
    expect(byScope).toEqual([
        { group: { scope: "space-1" }, steps: [{ start: 0, value: 6, events: 6 }] },
    ]);
    expect([
        await fold("sum"),
        await fold("average"),
        await fold("min"),
        await fold("max"),
        await fold("last"),
        counted,
    ]).toEqual([
        [
            [
                "bucket.bytes",
                [
                    [at(0), 5, 1],
                    [at(10), 7, 1],
                ],
            ],
            [
                "db.bytes",
                [
                    [at(0), 30, 2],
                    [at(10), 70, 2],
                ],
            ],
        ],
        [
            [
                "bucket.bytes",
                [
                    [at(0), 5, 1],
                    [at(10), 7, 1],
                ],
            ],
            [
                "db.bytes",
                [
                    [at(0), 15, 2],
                    [at(10), 35, 2],
                ],
            ],
        ],
        [
            [
                "bucket.bytes",
                [
                    [at(0), 5, 1],
                    [at(10), 7, 1],
                ],
            ],
            [
                "db.bytes",
                [
                    [at(0), 10, 2],
                    [at(10), 30, 2],
                ],
            ],
        ],
        [
            [
                "bucket.bytes",
                [
                    [at(0), 5, 1],
                    [at(10), 7, 1],
                ],
            ],
            [
                "db.bytes",
                [
                    [at(0), 20, 2],
                    [at(10), 40, 2],
                ],
            ],
        ],
        [
            [
                "bucket.bytes",
                [
                    [at(0), 5, 1],
                    [at(10), 7, 1],
                ],
            ],
            [
                "db.bytes",
                [
                    [at(0), 20, 2],
                    [at(10), 40, 2],
                ],
            ],
        ],
        [{ group: {}, steps: [{ start: at(0), value: 6, events: 6 }] }],
    ]);
});

test("store nullable integer keys", async () => {
    const { store } = await open([line]);

    // append a line of known severity and one of unknown
    await store.append(line, [severityLine("known", 9), severityLine("unknown", null)]);

    // read the severe lines, then every line's severity
    const severe = await store.query(line, {
        scopes: ["space-1"],
        where: Filter.parse("severity >= 9"),
    });
    const every = await store.query(line, { scopes: ["space-1"] });
    expect([
        severe.events.map((event) => event.id),
        every.events.map((event) => [event.id, event.keys.severity]),
    ]).toEqual([
        ["known"],
        [
            ["known", 9],
            ["unknown", null],
        ],
    ]);
});

test("drop failed at-most-once events", async () => {
    const fixture = await open([line]);
    const { store, database } = fixture;

    // append a log line once its table is gone
    await database.database.transaction(
        async (transaction) => await transaction.run(sql`DROP TABLE ${line.table}`),
    );
    await store.append(line, [
        {
            scope: "space-1",
            id: "l",
            time: at(1),
            keys: { severity: 9 },
            data: { message: "hi" },
        },
    ]);

    // capture the failed write as the event package's exception
    expect(fixture.telemetry.take()).toEqual([
        { scope: "@destack/event", ...MISSING_LINE_TABLE[TestDatabase.target()] },
    ]);
});

test("store exactly-once on commit", async () => {
    const { store, database } = await open([reading, line]);

    // append inside a transaction that fails, then inside one that commits
    await database.database
        .transaction(async (transaction) => {
            await store.append(reading, [measured("lost", 1, "db.bytes", 1)], transaction);
            throw new Error("the call failed");
        })
        .catch(() => undefined);
    await database.database.transaction(async (transaction) => {
        await store.append(reading, [measured("kept", 2, "db.bytes", 2)], transaction);
    });

    // an at-most-once kind refuses a caller's transaction
    const refused = await database.database
        .transaction((transaction) =>
            store.append(
                line,
                [
                    {
                        scope: "space-1",
                        id: "l",
                        time: at(1),
                        keys: { severity: 9 },
                        data: { message: "hi" },
                    },
                ],
                transaction,
            ),
        )
        .catch((error: unknown) => (error instanceof Error ? error.message : "thrown"));

    expect([
        (await store.query(reading, { scopes: ["space-1"] })).events.map((event) => event.id),
        refused,
    ]).toEqual([
        ["kept"],
        `event kind '${line.key}' is stored at most once and cannot join a caller's transaction`,
    ]);
});

test("seal and forget personal values", async () => {
    const fixture = await open([call]);
    const { store, database } = fixture;

    // record three calls of one person and one of another, flushing them
    await store.append(call, [
        personalCall("a", 1, "ada"),
        personalCall("b", 2, "ada"),
        personalCall("c", 3, "ada"),
    ]);
    await database.database.transaction((transaction) =>
        store.append(call, [personalCall("d", 4, "bo")], transaction),
    );
    const rows = await database.database.select({ data: call.table.data }).from(call.table);
    await fixture.simulation.idle();
    await store.append(call, [personalCall("e", 5, "ada")]);
    const before = await store.query(call, { scopes: ["space-1"] });

    // forget the person
    await store.forget(["ada"]);
    const after = await store.query(call, { scopes: ["space-1"] });
    expect([
        rows.length,
        rows.some((row) => JSON.stringify(row.data).includes("example.com")),
        rows.some((row) => JSON.stringify(row.data).includes("secret")),
        before.events.map((event) => event.data.address),
        after.events.map((event) => [event.id, event.data.address]),
    ]).toEqual([
        4,
        false,
        false,
        [
            "ada@example.com",
            "ada@example.com",
            "ada@example.com",
            "bo@example.com",
            "ada@example.com",
        ],
        [
            ["a", undefined],
            ["b", undefined],
            ["c", undefined],
            ["d", "bo@example.com"],
            ["e", undefined],
        ],
    ]);
});

test("lock and chain segments", async () => {
    const fixture = await open([call]);
    const { store, database } = fixture;

    // flush two segments of two calls each as the first turns an hour old
    await store.append(
        call,
        [1, 2, 3, 4].map((minute) => ({
            scope: "space-1",
            id: `c${String(minute)}`,
            time: at(minute),
            keys: { actor: "ada", method: "update" },
            data: {},
        })),
    );
    await fixture.simulation.run(TEST_START + 61 * MINUTE);
    const segments = await database.database.select().from(eventSegment).orderBy(eventSegment.from);
    const [first, second] = segments;

    // lease and lock the first segment's blob until it expires, a retention after its last event
    const [leased] = await database.database
        .select({ until: blobTable.leasedUntil, pack: blobTable.pack })
        .from(blobTable)
        .where(eq(blobTable.digest, present(first, "the first segment").digest));
    const pack = present(leased, "the blob").pack;
    const [locked] = await database.database
        .select({ until: blobPackTable.until })
        .from(blobPackTable)
        .where(eq(blobPackTable.pack, pack));
    const expiresAt = TEST_START + 2 * MINUTE + 400 * DAY;
    expect([
        segments.length,
        second?.previous === first?.digest,
        first?.previous,
        leased?.until,
        locked?.until,
        first?.expiresAt,
    ]).toEqual([2, true, null, expiresAt, expiresAt, expiresAt]);
});

test("flush the latest images of hot events", async () => {
    const fixture = await open([loggedCall]);
    const { store, database } = fixture;
    const scopes = ["space-1"] as const;

    // append three calls and update the first
    const [first, second, third] = [
        personalCall("c1", 1, "ada"),
        personalCall("c2", 2, "bob"),
        personalCall("c3", 3, "ada"),
    ];
    await database.database.transaction(async (transaction) => {
        await store.append(loggedCall, [first, second, third], transaction);
    });
    const updated = { ...first, keys: { actor: "ada", method: "delete" } };
    await database.database.transaction(async (transaction) => {
        await store.update(loggedCall, [{ before: first, after: updated }], transaction);
    });

    // read the latest hot images
    const read = async () => ({
        all: (await store.query(loggedCall, { scopes })).events.map((event) => [
            event.id,
            event.keys.method,
            event.data.address,
        ]),
        gotten: (await store.get(loggedCall, { scopes, id: "c1" }))?.keys.method,
        ada: (
            await store.query(
                loggedCall,
                { scopes, where: { actor: "ada" } },
                { order: "descending" },
            )
        ).events.map((event) => event.id),
        counted: await store.series(loggedCall, { scopes }, { fold: "count", group: ["method"] }),
    });
    const hot = await read();

    // read them again after a flush
    await fixture.simulation.run(TEST_START + 17 * MINUTE);
    const segments = await database.database.select().from(eventSegment);
    const flushed = await read();
    const expected = {
        all: [
            ["c1", "delete", "ada@example.com"],
            ["c2", "update", "bob@example.com"],
            ["c3", "update", "ada@example.com"],
        ],
        gotten: "delete",
        ada: ["c3", "c1"],
        counted: [
            { group: { method: "delete" }, steps: [{ start: 0, value: 1, events: 1 }] },
            { group: { method: "update" }, steps: [{ start: 0, value: 2, events: 2 }] },
        ],
    };
    expect({
        hot,
        flushed,
        segments: segments.map((segment) => [segment.rows, segment.previous === null]),
    }).toEqual({
        hot: expected,
        flushed: expected,
        segments: [
            [2, true],
            [1, false],
        ],
    });
});

test("flush the log through its end at once", async () => {
    const fixture = await open([loggedCall]);
    const { store, database } = fixture;
    const scopes = ["space-1"] as const;

    // append three calls and flush before their age is due
    const calls = [
        personalCall("c1", 1, "ada"),
        personalCall("c2", 2, "bob"),
        personalCall("c3", 3, "ada"),
    ];
    await database.database.transaction(async (transaction) => {
        await store.append(loggedCall, calls, transaction);
    });
    const before = await store.unflushed();
    await store.flush();

    // read every call from the segments alone
    const segments = await database.database.select().from(eventSegment);
    const { sequence } = await database.database.log.position();
    expect({
        segments: segments.map((segment) => segment.rows),
        checkpoint: await database.database.log.checkpoint(
            `${loggedCall.table[TABLE].sqlName}/flush`,
        ),
        read: (await store.query(loggedCall, { scopes })).events.map((event) => event.id),
        unflushed: [before, await store.unflushed()],
    }).toEqual({
        segments: [2, 1],
        checkpoint: sequence,
        read: ["c1", "c2", "c3"],
        unflushed: [new Map([["logged-call", 3]]), new Map([["logged-call", 0]])],
    });
});

test("read an event's latest flush", async () => {
    const fixture = await open([loggedCall]);
    const { store, database } = fixture;
    const scopes = ["space-1"] as const;

    // flush a call before and after an update
    const first = personalCall("c1", 1, "ada");
    const updated = { ...first, keys: { actor: "ada", method: "delete" } };
    await database.database.transaction(async (transaction) => {
        await store.append(loggedCall, [first], transaction);
    });
    await fixture.simulation.run(TEST_START + 17 * MINUTE);
    await database.database.transaction(async (transaction) => {
        await store.update(loggedCall, [{ before: first, after: updated }], transaction);
    });
    const hot = (await store.query(loggedCall, { scopes })).events.map((event) => event.keys);
    await fixture.simulation.run(TEST_START + 33 * MINUTE);

    // read only the update
    const flushed = (await store.query(loggedCall, { scopes })).events.map((event) => event.keys);
    const stale = await store.query(loggedCall, { scopes, where: { method: "update" } });
    const counted = await store.series(loggedCall, { scopes }, { fold: "count" });
    expect({
        segments: (await database.database.select().from(eventSegment)).length,
        hot,
        flushed,
        stale: stale.events,
        counted: counted.map((series) => series.steps.map((step) => step.value)),
    }).toEqual({
        segments: 2,
        hot: [updated.keys],
        flushed: [updated.keys],
        stale: [],
        counted: [[1]],
    });
});

test("refuse updates of a table kind", async () => {
    const fixture = await open([loggedCall, call]);

    // refuse an update of events in a table
    const { database } = fixture.database;
    await expect(
        database.transaction((transaction) => fixture.store.update(call, [], transaction)),
    ).rejects.toThrow(
        new TypeError(
            `event kind '${call.key}' stores its hot events in a table, which only appends`,
        ),
    );
});

test("compact and expire segments", async () => {
    // retain readings two days
    const scoped = testKind({
        ...READING,
        policy: { flush: { maxAge: MINUTE, maxRows: 4 }, retention: 2 * DAY },
    });
    const fixture = await TestEventStore.open([scoped]);
    onTestFinished(() => fixture[Symbol.asyncDispose]());
    await fixture.simulation.jump(TEST_START);
    const { store, database } = fixture;

    // flush one reading at a time as each settles past its age
    for (const minute of [1, 2, 3]) {
        await store.append(scoped, [measured(`r${String(minute)}`, minute, "db.bytes", minute)]);
        await pass(fixture, minute);
    }
    const compacted = await database.database
        .select()
        .from(eventSegment)
        .orderBy(eventSegment.from);
    const read = await store.query(scoped, { scopes: ["space-1"] });

    // expire every segment three days later, collecting its blob a grace later
    await fixture.simulation.jump(TEST_START + 3 * DAY);
    await fixture.simulation.run(TEST_START + 3 * DAY + 61 * MINUTE);
    expect([
        compacted.map((segment) => segment.rows),
        read.events.map((event) => event.id),
        (await database.database.select().from(eventSegment)).length,
        (await database.database.select().from(blobTable)).length,
        (await store.query(scoped, { scopes: ["space-1"] })).events,
    ]).toEqual([[2, 1], ["r1", "r2", "r3"], 0, 0, []]);
});

test("decode the segments of a page alone", async () => {
    // flush twelve readings into segments of three, two of them at one minute
    const fixture = await open();
    const { store, blobs, simulation } = fixture;
    const minutes = [1, 2, 3, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (const [index, minute] of minutes.entries()) {
        await store.append(reading, [measured(`r${String(index + 10)}`, minute, "db.bytes", 1)]);
    }
    await simulation.run(TEST_START + 80 * MINUTE);
    const environment = simulation.environment("archive");
    const archive = new EventArchive({ blobs, environment });
    const filter: EventFilter = { scopes: ["space-1"] };
    const chosen = await archive.choose(reading, filter, undefined, "ascending");
    const all = minutes.map((_, index) => `r${String(index + 10)}`);

    // read every page size in both orders, page by page
    const read = async (order: EventOrder, limit: number) => {
        const ids: string[] = [];
        let after: EventCursor | undefined;
        do {
            const page = await store.query(reading, filter, {
                order,
                limit,
                ...(after === undefined ? {} : { after }),
            });
            ids.push(...page.events.map((event) => event.id));
            after = page.cursor;
        } while (after !== undefined);

        return ids;
    };
    for (const limit of all.keys()) {
        expect([await read("ascending", limit + 1), await read("descending", limit + 1)]).toEqual([
            all,
            all.toReversed(),
        ]);
    }

    // count the segments whose blobs a page of two reads
    const placed: string[] = [];
    const placements = blobs.placements.bind(blobs);
    blobs.placements = (digests, database) => {
        placed.push(...digests);

        return placements(digests, database);
    };
    const page = { order: "descending", limit: 2 } as const;
    const latest = await Array.fromAsync(archive.decode(reading, chosen, filter, page));
    expect({
        latest: latest.flat().map((event) => event.id),
        segments: chosen.length,
        decoded: placed.length,
    }).toEqual({ latest: ["r21", "r20"], segments: 4, decoded: 1 });
});

test("read collected segments as deleted", async () => {
    // flush three readings into one segment, and choose it before it expires
    const fixture = await open();
    const { store, blobs, simulation } = fixture;
    await store.append(
        reading,
        [1, 2, 3].map((minute) => measured(`r${String(minute)}`, minute, "db.bytes", minute)),
    );
    await simulation.run(TEST_START + 61 * MINUTE);
    const environment = simulation.environment("archive");
    const archive = new EventArchive({ blobs, environment });
    const filter: EventFilter = { scopes: ["space-1"] };
    const chosen = await archive.choose(reading, filter, undefined, "ascending");

    // decode the chosen segment as its pack goes
    const decoded: unknown[] = [];
    const digest = nth(chosen, 0).digest;
    const remove = blobs.storage.delete.bind(blobs.storage);
    blobs.storage.delete = async (pack) => {
        const read = Array.fromAsync(archive.decode(reading, chosen, filter));
        decoded.push(await read.catch((error: unknown) => error));
        await remove(pack);
    };

    // expire it two days later, collecting its blob a grace later
    await simulation.jump(TEST_START + 2 * DAY);
    await simulation.run(TEST_START + 2 * DAY + 61 * MINUTE);

    // find the segment deleted, since its blob row goes before its pack
    expect({ chosen: chosen.length, decoded }).toEqual({
        chosen: 1,
        decoded: [new DeletedSegment(digest)],
    });
});

test("drop expired locked events", async () => {
    // settle a call only once it is past its retention of 400 days
    const fixture = await open([call]);
    const { store, database } = fixture;
    await store.append(call, [
        {
            scope: "space-1",
            id: "c1",
            time: at(1),
            keys: { actor: "ada", method: "update" },
            data: {},
        },
    ]);
    await fixture.simulation.jump(TEST_START + 401 * DAY);

    // write no segment and no blob its lease would keep, and read nothing
    expect([
        (await database.database.select().from(eventSegment)).length,
        (await database.database.select().from(blobTable)).length,
        (await store.query(call, { scopes: ["space-1"] })).events,
    ]).toEqual([0, 0, []]);
});

test("select by reference key", async () => {
    // store visits of meters, each meter one reference over its type and identifier columns
    const visit = new EventKind({
        package: meters,
        name: "visit",
        keys: schema.object({ meterType: schema.string(), meterId: schema.string() }),
        data: schema.object({}),
        delivery: "exactly-once",
        policy: { flush: { maxAge: 60 * MINUTE, maxRows: 100 }, retention: DAY },
        table: defineTable(
            "event_visit",
            {
                meterType: text("meter_type"),
                meterId: text("meter_id"),
                ...eventColumns(),
            },
            {
                log: { appendOnly: true },
                composites: {
                    meter: new Composite({
                        schema: schema.object({ type: schema.string(), id: schema.string() }),
                        parts: { type: "meterType", id: "meterId" },
                        key: "id",
                    }),
                },
            },
            { package: meters },
        ),
    });
    const { store } = await open([visit]);
    const visited = (id: string, meter: string) => ({
        scope: "space-1",
        id,
        time: (TEST_START + MINUTE) * 1000,
        keys: { meterType: "gauge", meterId: meter },
        data: {},
    });
    await store.append(visit, [visited("a", "m-1"), visited("b", "m-2"), visited("c", "m-1")]);

    // list and fold by the meter, and refuse a condition on its identifier column
    const selected: EventFilter = { scopes: ["space-1"], where: { meter: { id: "m-1" } } };
    const listed = await store.query(visit, selected);
    const [counted] = await store.series(visit, selected, { fold: "count" });
    expect([
        listed.events.map((event) => event.id),
        counted?.steps.map((step) => step.value),
    ]).toEqual([["a", "c"], [2]]);
    await expect(
        store.query(visit, { scopes: ["space-1"], where: { meterId: "m-1" } }),
    ).rejects.toThrow("'meterId' is invalid: a column of 'meter', use 'meter' instead");
});

test("refuse unknown keys", async () => {
    const { store } = await open();

    await expect(
        store.query(reading, { scopes: ["space-1"], where: Filter.parse('owner = "x"') }),
    ).rejects.toThrow("condition is invalid: missing field 'owner'");
});

test("refuse data in conditions, groups and measures", async () => {
    // ask for the data itself and for an entry of it
    const { store } = await open();
    const kind: EventKind = reading;
    const scopes = ["space-1"] as const;
    const entry = { "data.note": "x" };
    const requests = [
        store.query(reading, { scopes, where: entry }),
        store.query(reading, { scopes, where: { data: { isNotNull: true } } }),
        store.query(reading, { scopes, where: { NOT: { OR: [entry] } } }),
        store.query(reading, { scopes, where: { meter: { field: "data.note" } } }),
        store.changes(reading, { scopes, where: entry }, 0),
        store.series(kind, { scopes, where: entry }, { fold: "count" }),
        store.series(kind, { scopes }, { fold: "count", group: ["meter", "data.note"] }),
        store.series(kind, { scopes }, { fold: "max", measure: "data.note" }),
    ];

    // refuse each by the name
    expect(await Promise.all(requests.map((request) => refusal(request)))).toEqual([
        missing("data.note"),
        missing("data"),
        missing("data.note"),
        missing("data.note"),
        missing("data.note"),
        missing("data.note"),
        missing("data.note"),
        missing("data.note"),
    ]);
});

test("fold flushed events alone", async () => {
    // flush every reading as the first turns an hour old
    const { store, simulation } = await open();
    await store.append(
        reading,
        [1, 2, 3].map((minute) => measured(`r${String(minute)}`, minute, "db.bytes", minute + 4)),
    );
    await simulation.run(TEST_START + 61 * MINUTE);
    expect(await store.database.select().from(reading.table)).toEqual([]);

    // fold them, and a meter without readings
    const fold = async (name: "min" | "count", meter: string) =>
        await store.series(
            reading,
            { scopes: ["space-1"], where: { meter } },
            { fold: name, measure: "value" },
        );
    expect([
        await fold("min", "db.bytes"),
        await fold("min", "cpu"),
        await fold("count", "cpu"),
    ]).toEqual([
        [{ group: {}, steps: [{ start: 0, value: 5, events: 3 }] }],
        [{ group: {}, steps: [] }],
        [{ group: {}, steps: [{ start: 0, value: 0, events: 0 }] }],
    ]);
});

test("refuse to fold text", async () => {
    // fold a text key by each fold that reads numbers
    const { store } = await open();
    const filter = { scopes: ["space-1"] } as const;
    const folds = ["sum", "count", "min", "max", "average", "last"] as const;
    const refused = await Promise.all(
        folds.map((fold) => refusal(store.series(reading, filter, { fold, measure: "meter" }))),
    );

    // refuse each, and count the distinct values
    expect(refused).toEqual(
        folds.map((fold) => [
            "BAD_REQUEST",
            "SERIES_INVALID",
            `series '${fold}' is invalid: cannot fold text key 'meter'`,
        ]),
    );
    await store.append(reading, [measured("a", 1, "db.bytes", 10), measured("b", 2, "cpu", 5)]);
    expect(await store.series(reading, filter, { fold: "unique", measure: "meter" })).toEqual([
        { group: {}, steps: [{ start: 0, value: 2, events: 2 }] },
    ]);
});

test("read rows as events", () => {
    const event = {
        scope: "space-1",
        id: "reading-1",
        time: TEST_START * 1000,
        keys: { meter: "power", resource: "machine-1", value: 42 },
        data: { unit: "W" },
    };
    const row = { ...reading.row(event), sequence: 1 };

    // read the row back with its keys typed by the kind
    const read = reading.event(row);
    expect([read, read.keys.value + 1]).toEqual([event, 43]);

    // refuse a key value the kind does not accept
    expect(() => reading.event({ ...row, value: null })).toThrow(schema.Error);
});

/** Declare a reading kind with some keys and extra options. */
function declareReading(
    keys: Readonly<Record<string, schema.Schema<string | number | null>>>,
    extra: object,
) {
    return testKind({
        package: meters,
        name: "reading",
        keys: schema.object(keys),
        data: schema.object({ address: schema.string().exactOptional() }),
        delivery: "exactly-once",
        policy: { flush: { maxAge: MINUTE, maxRows: 10 }, retention: MINUTE },
        ...extra,
    });
}

test("refuse invalid kinds", () => {
    expect(() => declareReading({ actor: schema.number() }, { subject: ["actor"] })).toThrow(
        "event kind 'reading' must have text subject keys",
    );
    expect(() => declareReading({}, { distribution: "histogram" })).toThrow(
        "event kind 'reading' has no data entry 'histogram' for its distribution",
    );
});

/** Timings of a space's operations, each recording a distribution of durations. */
const timing = testKind({
    package: meters,
    name: "timing",
    keys: schema.object({ operation: schema.string() }),
    data: schema.object({ histogram: Histogram.exactOptional() }),
    delivery: "exactly-once",
    policy: { flush: { maxAge: 60 * MINUTE, maxRows: 2 }, retention: DAY },
    distribution: "histogram",
});

/** A timing of an operation some minutes after the start, recording values in scale 0 buckets. */
function timed(id: string, minute: number, operation: string, histogram?: Histogram) {
    return {
        scope: "space-1",
        id,
        time: at(minute),
        keys: { operation },
        data: histogram === undefined ? {} : { histogram },
    };
}

/** A histogram at scale 0 of values in one bucket, where bucket i counts (2^i, 2^(i+1)]. */
function oneBucket(index: number, value: number, count = 1): Histogram {
    return {
        count,
        sum: value * count,
        min: value,
        max: value,
        scale: 0,
        zeroCount: 0,
        positive: { offset: index, counts: [count] },
        negative: { offset: 0, counts: [] },
    };
}

test("fold distributions", async () => {
    // flush saves of 3, 12 and 12 and a load of 0, and leave a save of 5 and an empty one hot
    const fixture = await open([timing, reading]);
    const { store } = fixture;
    const zero = { ...oneBucket(0, 0), zeroCount: 1, positive: { offset: 0, counts: [] } };
    await store.append(timing, [
        timed("a", 1, "save", oneBucket(1, 3)),
        timed("b", 2, "save", oneBucket(3, 12, 2)),
        timed("d", 3, "load", zero),
    ]);
    await fixture.simulation.idle();
    await store.append(timing, [timed("c", 4, "save", oneBucket(2, 5)), timed("e", 5, "save")]);

    // fold the median and the 99th percentile per operation over one step
    const fold = async (name: "p50" | "p99") =>
        (
            await store.series(
                timing,
                { scopes: ["space-1"], where: { time: { gte: at(0) } } },
                { fold: name, group: ["operation"] },
            )
        )
            .toSorted((left, right) =>
                String(left.group["operation"]).localeCompare(String(right.group["operation"])),
            )
            .map((series) => [
                series.group["operation"],
                series.steps.map((step) => [step.start, step.value, step.events]),
            ]);

    // refuse a quantile of a kind without distributions, and one measuring a key
    const quantile = { scopes: ["space-1"] } as const;
    const unrecorded = refusal(store.series(reading, quantile, { fold: "p50" }));
    const keyed = refusal(store.series(timing, quantile, { fold: "p50", measure: "operation" }));

    // read each quantile as its bucket's geometric middle: 2^2.5 at rank 1.5, 2^3.5 at rank 2.97
    expect([await fold("p50"), await fold("p99"), await unrecorded, await keyed]).toEqual([
        [
            ["load", [[at(0), 0, 1]]],
            ["save", [[at(0), 2 ** 2.5, 3]]],
        ],
        [
            ["load", [[at(0), 0, 1]]],
            ["save", [[at(0), 2 ** 3.5, 3]]],
        ],
        [
            "BAD_REQUEST",
            "SERIES_INVALID",
            `series 'p50' is invalid: missing distributions in kind '${reading.key}'`,
        ],
        [
            "BAD_REQUEST",
            "SERIES_INVALID",
            "series 'p50' is invalid: reads distributions and cannot measure a key",
        ],
    ]);
});

/** Requests of a space: their status and their open-ended attributes, flushed every two. */
const request = testKind({
    package: meters,
    name: "request",
    keys: schema.object({
        status: schema.number().int(),
        attributes: schema.record(
            schema.string(),
            schema.union([schema.string(), schema.number(), schema.boolean()]),
        ),
    }),
    data: schema.object({}),
    delivery: "exactly-once",
    policy: { flush: { maxAge: 60 * MINUTE, maxRows: 2 }, retention: DAY },
});

/** Read each route's single step of a series grouped by route. */
function byRoute(series: readonly Series[]): Record<string, number | undefined> {
    return Object.fromEntries(
        series.map((entry) => [
            String(entry.group["attributes.http.route"]),
            entry.steps[0]?.value,
        ]),
    );
}

/** A request some minutes after the start, on a route by a user. */
function served(id: string, minute: number, route: string, user: string, status = 200) {
    return {
        scope: "space-1",
        id,
        time: at(minute),
        keys: { status, attributes: { "http.route": route, user } },
        data: {},
    };
}

test("group map entries", async () => {
    // flush four requests into segments and leave one hot
    const fixture = await open([request]);
    const { store } = fixture;
    await store.append(request, [
        served("a", 1, "/notes", "ada"),
        served("b", 2, "/tasks", "ada"),
        served("c", 3, "/notes", "bob", 500),
        served("d", 4, "/notes", "ada"),
    ]);
    await fixture.simulation.idle();
    await store.append(request, [served("e", 5, "/notes", "cy")]);

    // page the notes requests newest first, two at a time
    const notes = {
        scopes: ["space-1"] as const,
        where: Filter.parse('attributes.http.route = "/notes"', { isRelational: false }),
    };
    const first = await store.query(request, notes, { limit: 2, order: "descending" });
    const second = await store.query(request, notes, {
        limit: 2,
        order: "descending",
        ...(first.cursor === undefined ? {} : { after: first.cursor }),
    });

    // count requests and distinct users per route, skip text entries, and refuse a kind listed twice
    const routes = await store.series(
        request,
        { scopes: ["space-1"] },
        {
            fold: "count",
            group: ["attributes.http.route"],
        },
    );
    const users = await store.series(
        request,
        { scopes: ["space-1"] },
        {
            measure: "attributes.user",
            fold: "unique",
            group: ["attributes.http.route"],
        },
    );
    const largest = await store.series(
        request,
        { scopes: ["space-1"] },
        { measure: "attributes.user", fold: "max" },
    );
    const failed = await store.query(request, {
        scopes: ["space-1"],
        where: Filter.parse('attributes.http.route = "/notes" AND status >= 500', {
            isRelational: false,
        }),
    });
    const twice = await TestEventStore.open([request, request]).then(
        () => "opened",
        (error: unknown) => String(error),
    );

    expect({
        pages: [first.events.map((event) => event.id), second.events.map((event) => event.id)],
        routes: byRoute(routes),
        users: byRoute(users),
        largest,
        failed: failed.events.map((event) => event.id),
        found: store.kind(request.key) === request,
        twice,
    }).toEqual({
        pages: [
            ["e", "d"],
            ["c", "a"],
        ],
        routes: { "/notes": 4, "/tasks": 1 },
        users: { "/notes": 3, "/tasks": 1 },
        largest: [{ group: {}, steps: [] }],
        failed: ["c"],
        found: true,
        twice: `TypeError: event kind '${request.key}' is registered twice`,
    });
});
