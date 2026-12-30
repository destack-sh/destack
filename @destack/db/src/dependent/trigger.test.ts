import { expect, onTestFinished, test, refusal } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TestDatabase } from "../test/database.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { asc, defineTable, eq, TABLE, Table, text } from "../index.ts";
import { declareState } from "../migration/state.ts";
import { photo, post, remark, section } from "./test/fixture.ts";
import { testSimulation } from "@destack/test/world";

test("delete dependent rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([remark, post, section, photo], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const read = async () =>
        (await database.select({ id: remark.id }).from(remark).orderBy(asc(remark.id))).map(
            (row) => row.id,
        );

    // remark on two posts, a section and a photo
    await database.insert(post).values([{ id: "a" }, { id: "b" }]);
    await database.insert(section).values([{ id: "s", postId: "a" }]);
    await database.insert(photo).values([{ id: "a" }]);
    await database.insert(remark).values([
        { id: "1", subjectType: "post", subjectId: "a" },
        { id: "2", subjectType: "post", subjectId: "b" },
        { id: "3", subjectType: "section", subjectId: "s" },
        { id: "4", subjectType: "photo", subjectId: "a" },
    ]);

    // delete the first post's and its section's remarks
    await database.delete(post).where(eq(post.id, "a"));
    expect(await read()).toEqual(["2", "4"]);

    // refuse deleting the remarked photo
    expect(await refusal(() => database.delete(photo).where(eq(photo.id, "a")))).toEqual([
        "PRECONDITION_FAILED",
        "REFERENCE_BLOCKED",
        "cannot change the record: the change would leave a reference to a missing record",
    ]);
    expect(await database.select().from(photo)).toEqual([{ id: "a" }]);
    expect(await read()).toEqual(["2", "4"]);
});

test("copy replica rows with dependents", async () => {
    // open posts with remarks
    const simulation = testSimulation();
    const storage = await TestDatabase.create([remark, post, section, photo], {
        environment: simulation.environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.insert(post).values([{ id: "a" }]);
        await transaction.insert(remark).values([{ id: "1", subjectType: "post", subjectId: "a" }]);
    });

    // insert as a replica without the marker, then delete beside the marker's insert and delete
    const counted = async (run: () => Promise<unknown>) => {
        const before = await Recording.read(simulation.telemetry);
        await run();

        return (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(database));
    };
    const inserted = await counted(() =>
        database.transaction((transaction) =>
            transaction.log.asReplica(async () => {
                await transaction.insert(post).values([{ id: "b" }]);
            }),
        ),
    );
    const deleted = await counted(() =>
        database.transaction((transaction) =>
            transaction.log.asReplica(async () => {
                await transaction.delete(post).where(eq(post.id, "a"));
            }),
        ),
    );

    // keep the deleted post's remark, which its source deletes and sends apart
    const remarks = await database.select({ id: remark.id }).from(remark);
    expect({ inserted, deleted, remarks: remarks.map((row) => row.id) }).toEqual({
        inserted: 2,
        deleted: 4,
        remarks: ["1"],
    });
});

/** Logged replies with the type and identifier of what they answer. */
const reply = defineTable(
    "dependent_reply",
    {
        /** The reply's identifier. */
        id: text("id").primaryKey(),
        /** The type of the answered row. */
        subjectType: text("subject_type").notNull(),
        /** The identifier of the answered row. */
        subjectId: text("subject_id").notNull(),
    },
    { log: {} },
);

/** The replies of a later release, which renames a column. */
const renamed = defineTable(
    "dependent_reply",
    {
        /** The reply's identifier. */
        id: text("id").primaryKey(),
        /** The type of the answered row. */
        subjectType: text("subject_type").notNull(),
        /** The identifier of the answered row. */
        answeredId: text("answered_id").notNull(),
    },
    { log: {}, moved: { columns: { answeredId: "subject_id" } } },
);

/** Letters deleting their replies. */
const letter = defineTable(
    "dependent_letter",
    {
        /** The letter's identifier. */
        id: text("id").primaryKey(),
    },
    {
        dependents: [
            {
                from: () => reply,
                key: "subjectId",
                where: { subjectType: "letter" },
                onDelete: "cascade",
            },
        ],
    },
);

test.each([
    ["unchanged", reply],
    ["renamed", renamed],
] as const)("delete %s dependents of dropped tables", async (_, staying) => {
    // reply to a letter and to a call of the same identifier
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([], { environment });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([reply, letter], { scope: "test" });
    await database.transaction(async (transaction) => {
        await transaction.insert(letter).values({ id: "a" });
        await transaction.insert(reply).values([
            { id: "1", subjectType: "letter", subjectId: "a" },
            { id: "2", subjectType: "call", subjectId: "a" },
        ]);
    });

    // leave the letters out, reading the replies and their log
    const { sequence } = await database.log.position();
    await database.migrate([staying], { scope: "test" });
    const { changes } = await database.log.read({ tables: [staying], after: sequence });
    const left = await database.select({ id: staying.id }).from(staying);

    // expect the letter's reply deleted, also in the log
    expect({
        left,
        logged: changes.map(({ operation, key }) => [operation, key.id]),
    }).toEqual({ left: [{ id: "2" }], logged: [["delete", "1"]] });
});

test("refuse dropping a table that a dependent restricts", async () => {
    // leave the photos out of a release keeping their remarks
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([], { environment });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate([remark, photo], { scope: "test" });
    const dropping = await refusal(database.migrate([remark], { scope: "test" }));

    expect(dropping).toEqual([
        "PRECONDITION_FAILED",
        "PLAN_BLOCKED",
        `cannot reach the desired state: table/${photo[TABLE].sqlName}: table '${remark[TABLE].sqlName}' stays and references it`,
    ]);
});

/** Posts of an earlier release, without dependents. */
const earlier = defineTable("dependent_post", {
    /** The post's identifier. */
    id: text("id").primaryKey(),
});

test("replicate a deletion after an update adds dependents", async () => {
    // migrate posts, then update them on the open connection to delete their remarks
    const environment = testSimulation().environment("test");
    const remarksOf = async (update: (database: DatabaseConnection) => Promise<unknown>) => {
        const storage = await TestDatabase.create([], { environment });
        onTestFinished(() => storage.close());
        const { database } = storage;
        await database.migrate([remark, earlier], { scope: "test" });
        await update(database);
        await database.insert(post).values([{ id: "a" }]);
        await database.insert(remark).values([{ id: "1", subjectType: "post", subjectId: "a" }]);

        // delete a post as a replica
        await database.transaction((transaction) =>
            transaction.log.asReplica(async () => {
                await transaction.delete(post).where(eq(post.id, "a"));
            }),
        );

        return (await database.select({ id: remark.id }).from(remark)).map((row) => row.id);
    };

    // leave the remark, whose deletion its source sends apart, also once states describe the posts
    expect([
        await remarksOf((database) => database.migrate([remark, post], { scope: "test" })),
        await remarksOf(async (database) => {
            await database.migrate([remark, post], { scope: "test" });
            const names = database.state.tables.map((table) => table[TABLE].sqlName);
            database.state.undeclare(names);
            const states = declareState([remark, post], database.dialect);
            database.state.declare(states.map((state) => Table.describe(state)));
        }),
    ]).toEqual([["1"], ["1"]]);
});
