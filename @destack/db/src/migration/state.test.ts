import { expect, single, test } from "@destack/test";
import { post, remark } from "../dependent/test/fixture.ts";
import { defineTable, Table, TABLE, text } from "../table/index.ts";
import { playlist } from "../multikey/test/fixture.ts";
import { mergeStates, retainStates } from "./merge.ts";
import {
    declareState,
    ENGINE,
    localState,
    namespaceState,
    previousNames,
    replicatedState,
} from "./state.ts";

/** Two releases of the package. */
const RELEASES = ["2026.10.0", "2026.10.1"].map((version) => ({
    package: { ...import.meta.destack.package, version },
}));

test("describe replicated dependents", () => {
    // replicate posts without their remarks, then beside them
    const replicated = new Set([post[TABLE].sqlName]);
    const alone = declareState([post], "sqlite", { replicated });
    const beside = declareState([post, remark], "sqlite", { replicated });

    // refuse local posts without their remarks
    expect(() => declareState([post], "sqlite")).toThrow(
        new TypeError(
            "dependents of 'dependent_post' reference undeclared table 'dependent_remark'",
        ),
    );
    expect(
        [alone, beside].map((states) => states.map((state) => state.dependents?.length ?? 0)),
    ).toEqual([[0], [1, 0]]);
});

test("describe a replicated state", () => {
    // declare a table with a required column and a unique one
    const note = defineTable("note", {
        id: text("id").primaryKey(),
        title: text("title").notNull().unique(),
    });
    const replicated = new Set([note[TABLE].sqlName]);

    for (const dialect of ["sqlite", "postgresql"] as const) {
        // replicate its state as a declaration of the replica does
        const state = replicatedState(single(declareState([note], dialect)), dialect);
        expect(state).toEqual(single(declareState([note], dialect, { replicated })));

        // describe the table with the column the database adds
        expect(Object.keys(Table.describe(state)[TABLE].columns)).toEqual([
            "id",
            "title",
            "is_replica",
        ]);
    }
});

test("merge replicated and owned tables", () => {
    // declare posts as a replica, as a follower does, and as their own package does
    const replicated = new Set([post[TABLE].sqlName]);
    const [followed] = declareState([post], "sqlite", { replicated });
    const [owned] = declareState([post, remark], "sqlite");

    // keep the owned table whole, whichever declaration comes first
    const merged = [
        mergeStates([[followed], [owned]].map((states) => states.flatMap((each) => each ?? []))),
        mergeStates([[owned], [followed]].map((states) => states.flatMap((each) => each ?? []))),
    ];
    expect(merged.map((each) => [each.declared, each.conflicts])).toEqual([
        [[owned], []],
        [[owned], []],
    ]);
});

test("retain the properties and log of older columns", () => {
    // rename a column, drop another, and move the property of a third to a new column
    const older = defineTable(
        "ticket",
        {
            id: text("id").primaryKey(),
            sentBy: text("sent_by").notNull(),
            seatRow: text("seat_row"),
            price: text("old_price"),
        },
        { log: {} },
        RELEASES[0],
    );
    const newer = defineTable(
        "ticket",
        { id: text("id").primaryKey(), sender: text("sender").notNull(), price: text("price") },
        { log: {}, moved: { columns: { sender: "sent_by" } } },
        RELEASES[1],
    );
    const [first, second] = [older, newer].map((table) => declareState([table], "sqlite"));

    // merge both releases, and the later one with the applied columns
    const merged = single(mergeStates([first ?? [], second ?? []]).declared);
    const applied = (first ?? []).map((state) => ({ state, engine: ENGINE }));
    const retained = single(retainStates(second ?? [], applied));
    expect(
        [merged, retained].map(({ properties, log }) => ({ properties, logged: log?.columns })),
    ).toEqual([
        {
            properties: {
                id: "id",
                sender: "sender",
                price: "price",
                sent_by: "sentBy",
                seat_row: "seatRow",
                old_price: "old_price",
            },
            logged: ["id", "sent_by", "seat_row", "old_price", "sender", "price"],
        },
        {
            properties: {
                id: "id",
                sender: "sender",
                price: "price",
                seat_row: "seatRow",
                old_price: "old_price",
            },
            logged: ["id", "sender", "price", "seat_row", "old_price"],
        },
    ]);
});

test("list previous names of a column", () => {
    // rename a column twice, and another back to a name that it had before
    const columns = {
        address: "street_name",
        street_name: "street",
        label: "title",
        title: "name",
        name: "title",
    };
    const read = (column: string) => previousNames({ moved: { columns } }, column);
    expect([read("address"), read("label"), read("weight")]).toEqual([
        ["street_name", "street"],
        ["title", "name"],
        [],
    ]);
});

test("namespace multikey tables", () => {
    // put the playlist's state in a namespace, as a database sharing a storage does
    const declared = single(
        declareState([playlist], "sqlite").filter((state) => state.multikeyIndexes !== undefined),
    );
    const state = namespaceState(declared, "space");

    // prefix both tables, which the index's triggers are written on
    expect(
        (state.multikeyIndexes ?? []).map((each) => [each.name, each.table, each.entryTable]),
    ).toEqual([
        [
            "playlist_track",
            "space.destack__db__playlist",
            "space.destack__db__playlist_track_entry",
        ],
    ]);
    expect(localState(state, "space")).toEqual(declared);
});
