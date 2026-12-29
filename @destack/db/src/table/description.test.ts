import { sql } from "../sql/index.ts";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { defineTable, Table, TABLE } from "../table/table.ts";
import { integer, json, text, textEnum } from "../table/column.ts";
import { index, unique } from "./constraint.ts";
import { describeTable } from "./description.ts";
import { declareState } from "../migration/state.ts";
import { present, schema } from "@destack/schema";
import { TEST_CIPHER, TestDatabase } from "../test/database.ts";
import { testSimulation } from "@destack/test/world";

/** Lamps with an enumerated state. */
const lamp = defineTable("describe_lamp", {
    /** The lamp's identifier. */
    id: text("id").primaryKey(),
    /** The state, absent before wiring. */
    state: textEnum("state", ["on", "off"]),
});

/** Lights logged under their space, with properties apart from their SQL names. */
const light = defineTable(
    "describe_light",
    {
        /** The light's identifier. */
        id: text("id").primaryKey(),
        /** The space with the light. */
        scope: text("scope").notNull(),
        /** When the light was switched last, in UTC epoch milliseconds. */
        switchedAt: integer("switched_at"),
        /** The wiring key, left out of the log. */
        wiringKey: text("wiring_key").sensitive(),
        /** The brightness in percent. */
        brightness: integer("brightness").notNull().default(80),
    },
    { log: {} },
);

/** Shelves with empty defaults. */
const shelf = defineTable("describe_shelf", {
    /** The shelf's identifier. */
    id: text("id").primaryKey(),
    /** The labels on the shelf. */
    labels: json("labels", schema.array(schema.string())).notNull().default([]),
    /** The shelf's layout. */
    layout: json("layout", schema.record(schema.string(), schema.number())).notNull().default({}),
});

test("fill JSON defaults", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([shelf], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    // insert through raw SQL to use the database defaults
    await storage.database.run(
        sql`INSERT INTO ${sql.relation(shelf[TABLE].sqlName)} (id) VALUES ('a')`,
    );
    expect(await storage.database.select().from(shelf)).toEqual([
        { id: "a", labels: [], layout: {} },
    ]);
});

test("enforce enums in the database", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([lamp], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    // accept each declared value and none
    await storage.database.insert(lamp).values([
        { id: "a", state: "on" },
        { id: "b", state: null },
    ]);
    expect(
        await refusal(
            storage.database.run(
                sql`INSERT INTO ${sql.relation(lamp[TABLE].sqlName)} (id, state) VALUES ('c', 'dim')`,
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "RECORD_INVALID",
        "record is invalid: fails check 'destack__db__describe_lamp_state_enum'",
    ]);
    expect((await storage.database.select().from(lamp)).length).toBe(2);
});

test("rebuild a table from state", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([light], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.transaction((transaction) =>
        transaction
            .insert(light)
            .values({
                id: "a",
                scope: "space-1",
                switchedAt: 1_790_000_000_000,
                wiringKey: "secret",
            })
            .execute(),
    );

    // rebuild the table from its state, each column under its property name
    const [state] = declareState([light], TestDatabase.target());
    const rebuilt = Table.describe(present(state, "the light's state"));

    // describe its columns as the declared ones, and read its rows by property
    const [copied] = await storage.database.select().from(rebuilt);
    expect([
        describeTable(rebuilt, TestDatabase.target()).columns,
        Object.keys(rebuilt[TABLE].logged),
        { ...copied, wiringKey: undefined },
    ]).toEqual([
        describeTable(light, TestDatabase.target()).columns,
        ["id", "scope", "switchedAt", "brightness"],
        {
            id: "a",
            scope: "space-1",
            switchedAt: 1_790_000_000_000,
            wiringKey: undefined,
            brightness: 80,
        },
    ]);

    // copy the unlogged column's encrypted text
    expect(TEST_CIPHER.decrypt(present(copied, "the copied row")["wiringKey"], "wiring_key")).toBe(
        "secret",
    );
});

test("classify a sensitive column of a table without a log", () => {
    // rebuild an unlogged table from its state
    const badge = defineTable("describe_badge", {
        id: text("id").primaryKey(),
        pin: json("pin", schema.object({ digits: schema.string() })).sensitive(),
    });
    const [state] = declareState([badge], TestDatabase.target());
    const { columns } = Table.describe(present(state, "the badge's state"))[TABLE];

    // leave the encrypted value opaque
    expect(
        Object.values(columns).map(({ definition: { name, kind, classification } }) => [
            name,
            kind,
            classification,
        ]),
    ).toEqual([
        ["id", "text", undefined],
        ["pin", "text", "sensitive"],
    ]);
});

test("drop each plain index another index or unique constraint covers", () => {
    // index a pair uniquely, then its first column, the pair, the second, and a part of the first
    const tagging = defineTable(
        "describe_tagging",
        {
            id: text("id").primaryKey(),
            parent: text("parent").notNull(),
            tag: text("tag").notNull(),
        },
        {
            constraints: (columns) => [
                unique("describe_tagging_once").on(columns.parent, columns.tag),
                index("describe_tagging_parent").on(columns.parent),
                index("describe_tagging_pair").on(columns.parent, columns.tag),
                index("describe_tagging_tag").on(columns.tag),
                index("describe_tagging_open")
                    .on(columns.parent)
                    .where({ tag: { isNotNull: true } }),
            ],
        },
    );

    // keep the second column's and the partial index, the unique constraint serving the rest
    const { indexes } = describeTable(tagging, "postgresql");
    expect(indexes.map((each) => each.name).toSorted()).toEqual([
        "destack__db__describe_tagging_open",
        "destack__db__describe_tagging_tag",
    ]);
});

test("refuse shared constraint names", () => {
    // declare a unique constraint and an index under one name
    const label = defineTable(
        "label",
        { id: text("id").primaryKey(), code: text("code").notNull() },
        {
            constraints: (columns) => [
                unique("label_code").on(columns.code),
                index("label_code").on(columns.code, columns.id),
            ],
        },
    );

    expect(() => describeTable(label, "postgresql")).toThrow(
        new TypeError(
            `table '${label[TABLE].sqlName}' declares '${label[TABLE].sqlName}_code' twice`,
        ),
    );
});
