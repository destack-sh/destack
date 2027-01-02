import { expect, onTestFinished, refusal, test } from "@destack/test";
import { TestDatabase } from "@destack/db/test";
import { eq, Table } from "@destack/db";
import { PackageId } from "@destack/package";
import { open, START } from "../test/fixture.ts";
import { Scope } from "./scope.ts";
import { testSimulation } from "@destack/test/world";

/** The package declaring the scope types of the scenarios. */
const PACKAGE_ID = PackageId.parse("package-01996ab0-0000-7000-8000-000000000009");

test("read chains and fence", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [Scope.table] });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    folder("account", Scope.universe.id, []),
                    folder("space", "account", ["account"]),
                    folder("orphan", "missing", ["missing"]),
                ]),
    );
    const chain = async (scope: string) =>
        (await Scope.chain(database.snapshot(), scope)).map((link) => link.object.id);

    // end every stored chain at the universe
    expect(await Promise.all(["space", Scope.universe.id].map(chain))).toEqual([
        ["space", "account", "universe"],
        ["universe"],
    ]);

    // refuse a scope missing its row or an ancestor's row
    expect(await Promise.all(["orphan", "unknown"].map((scope) => refusal(chain(scope))))).toEqual([
        [
            "NOT_FOUND",
            "SCOPE_NOT_FOUND",
            "scope 'orphan' is invalid: its ancestor 'missing' not found",
        ],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", "scope 'unknown' not found"],
    ]);

    // read a scope's object and refuse an unknown one
    expect(await Scope.object(database.snapshot(), "space")).toEqual({
        packageId: PACKAGE_ID,
        type: "folder",
        scope: "account",
        id: "space",
    });
    expect(await refusal(Scope.object(database.snapshot(), "unknown"))).toEqual([
        "NOT_FOUND",
        "SCOPE_NOT_FOUND",
        "scope 'unknown' not found",
    ]);

    // fence a scope for its target machine and lift the fence
    await database.commit((transaction) => Scope.fence(transaction, "space", "machine-b", 1000));
    const moved = async () =>
        (await Scope.chain(database.snapshot(), "space")).map((link) => link.movedTo);
    expect(await moved()).toEqual(["machine-b", undefined, undefined]);
    await database.commit((transaction) => Scope.unfence(transaction, "space"));
    expect(await moved()).toEqual([undefined, undefined, undefined]);
});

test("read scopes below", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [Scope.table] });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    folder("account", Scope.universe.id, []),
                    folder("space", "account", ["account"]),
                    folder("sibling", "account", ["account"]),
                    folder("room", "space", ["space", "account"]),
                    folder("hall", "space", ["space", "account"]),
                    folder("desk", "room", ["room", "space", "account"]),
                ]),
    );

    // read the space's subtree and a leaf's
    expect([
        await Scope.subtree(database.snapshot(), "space"),
        await Scope.subtree(database.snapshot(), "desk"),
    ]).toEqual([["space", "hall", "room", "desk"], ["desk"]]);
});

test("read thousands of scopes", async () => {
    // nest more scopes in a space than one condition may list, with one below each
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [Scope.table] });
    const numbers = Array.from({ length: 1200 }, (_, index) => String(index).padStart(4, "0"));
    const rooms = numbers.map((number) => `room-${number}`);
    const desks = numbers.map((number) => `desk-${number}`);
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    folder("space", Scope.universe.id, []),
                    ...rooms.map((room) => folder(room, "space", ["space"])),
                    ...desks.map((desk, index) =>
                        folder(desk, rooms[index] ?? "", [rooms[index] ?? "", "space"]),
                    ),
                ]),
    );

    // read them from above and by identifier
    const snapshot = database.snapshot();
    const read = await Scope.read(snapshot, rooms);
    expect({
        below: await Scope.subtree(snapshot, "space"),
        read: read.map((row) => row.scope),
    }).toEqual({ below: ["space", ...rooms, ...desks], read: rooms });
});

test("place a scope in its chain", () => {
    // read enclosure from the space's row alone
    const space = folder("space", "account", ["account"]);
    expect([
        Scope.within(space, "space"),
        Scope.within(space, "account"),
        Scope.within(space, Scope.universe.id),
        Scope.within(space, "sibling"),
        Scope.within(folder("account", Scope.universe.id, []), "space"),
    ]).toEqual([true, true, true, false, false]);
});

test("read many chains at once", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const database = await open({ simulation, tables: [Scope.table] });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    folder("account", Scope.universe.id, []),
                    folder("space", "account", ["account"]),
                    folder("other", "account", ["account"]),
                    folder("orphan", "missing", ["missing"]),
                ]),
    );

    // read shared chains, absent for orphaned and unknown scopes
    const chains = await Scope.chains(database.snapshot(), ["space", "other", "orphan", "unknown"]);
    expect(
        [...chains].map(([scope, links]) => [scope, links.map((link) => link.object.id)]),
    ).toEqual([
        ["space", ["space", "account", "universe"]],
        ["other", ["other", "account", "universe"]],
    ]);
});

test("fail commits read before fences", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const storage = await TestDatabase.create([Scope.table], {
        environment: simulation.environment("sync"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    folder("account", Scope.universe.id, []),
                    folder("space", "account", ["account"]),
                ]),
    );

    // write into the space, fencing the account after the first attempt read the chain
    let attempts = 0;
    const written = await storage.database.commit(async (transaction) => {
        attempts += 1;
        const chain = await Scope.chain(transaction.view(), "space");
        if (attempts === 1) {
            await storage.database.commit((fencing) =>
                Scope.fence(fencing, "account", "machine-b", 1000),
            );
        }
        const note = Table.complete(Scope.table, folder("note", "space", ["space", "account"]));
        await transaction.write({ table: Scope.table, before: null, after: note });

        return chain.map((link) => link.movedTo);
    });

    // commit the second attempt, which reads the fence
    const notes = await storage.database
        .select({ scope: Scope.table.scope })
        .from(Scope.table)
        .where(eq(Scope.table.scope, "note"));
    expect([attempts, written, notes]).toEqual([
        2,
        [undefined, "machine-b", undefined],
        [{ scope: "note" }],
    ]);
});

/** Describe a folder scope below a parent, with its ancestors nearest first. */
function folder(scope: string, parent: string, ancestors: string[]) {
    return {
        scope,
        parent,
        partition: Scope.universe.id,
        ancestors,
        packageId: PACKAGE_ID,
        type: "folder",
    };
}
