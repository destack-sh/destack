import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { TestDatabase } from "../test/database.ts";
import { schema } from "@destack/schema";
import { defineTable, Table, TABLE } from "./table.ts";
import {
    bigint,
    binary,
    boolean,
    identifier,
    integer,
    json,
    numeric,
    real,
    text,
} from "./column.ts";

/** A row of every column kind. */
const sample = defineTable("row_sample", {
    /** Text. */
    id: text("id").primaryKey(),
    /** A typed identifier. */
    owner: identifier("owner", "user"),
    /** An integer. */
    count: integer("count"),
    /** A real number. */
    ratio: real("ratio"),
    /** A boolean. */
    isOpen: boolean("is_open"),
    /** Structured JSON. */
    labels: json("labels", schema.array(schema.string())),
    /** Bytes. */
    content: binary("content"),
    /** An exact integer beyond the safe range. */
    views: bigint("views"),
    /** An exact decimal. */
    price: numeric("price"),
    /** An instant. */
    editedAt: integer("edited_at"),
});

/** Setting values: JSON null among them, and an optional note absent apart from null. */
const placed = defineTable("row_placed", {
    /** The setting's name. */
    id: text("id").primaryKey(),
    /** The value, any JSON. */
    value: json("value", schema.json()).notNull(),
    /** A note, any JSON, absent when unset. */
    note: json("note", schema.json()),
});

test("store JSON null apart from an absent value", async () => {
    // open a database with the setting values
    const storage = await TestDatabase.create([placed], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;

    // place null, a nested null and a value, with and without a note
    await database.insert(placed).values([
        { id: "theme", value: null, note: null },
        { id: "accent", value: { hue: null }, note: [null] },
        { id: "density", value: "compact" },
    ]);

    // read each back as written, the absent note as null
    expect(await database.select().from(placed).orderBy(placed.id)).toEqual([
        { id: "accent", value: { hue: null }, note: [null] },
        { id: "density", value: "compact", note: null },
        { id: "theme", value: null, note: null },
    ]);
});

test("roundtrip column kinds as JSON", () => {
    const row = {
        id: "a",
        owner: "user-01996ab0-0000-7000-8000-000000000001",
        count: 3,
        ratio: 0.5,
        isOpen: true,
        labels: ["draft"],
        content: new Uint8Array([1, 2, 255]),
        views: 9_007_199_254_740_993n,
        price: "12.50",
        editedAt: 1790416800123,
    };

    // round-trip each value through its JSON form
    const encoded = sample[TABLE].encode({ ...row, missing: 1 });
    expect(encoded).toEqual({
        id: "a",
        owner: "user-01996ab0-0000-7000-8000-000000000001",
        count: 3,
        ratio: 0.5,
        isOpen: true,
        labels: ["draft"],
        content: "AQL/",
        views: "9007199254740993",
        price: "12.50",
        editedAt: 1790416800123,
    });
    expect(Table.decode(sample, encoded)).toEqual(row);

    // read null values as null
    expect(sample[TABLE].encode({ id: "b", views: null })).toEqual({ id: "b", views: null });
    expect(Table.decode(sample, { id: "b", views: null })).toEqual({ id: "b", views: null });
});

test("leave out concealed columns", () => {
    // read a call's personal address inside its value, a personal email and a plain note
    const entry = defineTable("conceal_sample", {
        /** The identity. */
        id: text("id").primaryKey(),
        /** A call, its address personal. */
        data: json(
            "data",
            schema.object({
                method: schema.string(),
                address: schema.sensitive(schema.string(), "personal"),
            }),
        ),
        /** A personal email. */
        email: text("email").personal(),
        /** A plain note. */
        note: text("note"),
    });
    const row = {
        id: "one",
        data: { method: "update", address: "ada@example.com" },
        email: "ada@example.com",
        note: "hello",
    };

    // leave out every column readers lack, personal or plain, in rows and JSON
    expect([
        entry[TABLE].conceal(row, []),
        entry[TABLE].conceal(row, ["data", "email", "note"]),
        entry[TABLE].encodeLogged(row, ["data", "note"]),
    ]).toEqual([row, { id: "one" }, { id: "one", email: "ada@example.com" }]);
});

test("receive the fields of a later release and refuse them in a row to write", () => {
    // read a row whose columns have fields that this release lacks
    const later = defineTable("row_later", {
        id: text("id").primaryKey(),
        owner: json("owner", schema.object({ name: schema.string() })),
        places: json("places", schema.array(schema.object({ name: schema.string() }))).notNull(),
    });
    const row = { id: "a", owner: { name: "Ada", added: 1 }, places: [{ name: "Bern", added: 1 }] };
    const known = { id: "a", owner: { name: "Ada" }, places: [{ name: "Bern" }] };
    expect([Table.receive(later, row), Table.receive(later, known)]).toEqual([known, known]);
    expect(() => Table.decode(later, row)).toThrow(schema.Error);

    // refuse another type
    expect(() => Table.receive(later, { ...row, owner: { name: 1 } })).toThrow(schema.Error);
});
