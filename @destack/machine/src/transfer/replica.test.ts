import { expect, test, onTestFinished } from "@destack/test";
import { declareState, defineTable, Table, text } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { testSimulation } from "@destack/object/test";
import { Recipient } from "@destack/identity";
import { present, schema } from "@destack/schema";
import type { Environment } from "@destack/environment";
import { Scope, replicaTables } from "@destack/sync";
import { TransferReplica } from "./replica.ts";

/** The space that moves, with a room inside it. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c1");

/** Notes stored in any scope. */
const note = defineTable(
    "move_note",
    {
        /** The note's key. */
        id: text("id").primaryKey(),
        /** The scope the note lives in. */
        scope: text("scope").notNull(),
    },
    { log: {} },
);

/** A scope row below a parent. */
function scopeRow(scope: string, parent: string) {
    return {
        scope,
        parent,
        partition: SPACE,
        ancestors: [parent],
        packageId: schema
            .identifier("package")
            .parse("package-01996ab0-0000-7000-8000-0000000000c2"),
        type: "folder",
    };
}

/** Capture and verify a source's rows of the space in a target. */
async function move(
    source: DatabaseConnection,
    target: DatabaseConnection,
    world: Environment,
): Promise<TransferReplica> {
    // fence the source
    const leaving = await TransferReplica.of(source, SPACE, []);
    const scopes = await Scope.subtree(source.snapshot(), SPACE);
    const fenced = {
        position: await source.log.position(),
        digest: await TransferReplica.digest(source, leaving.digestTables(), scopes),
        scopes,
    };

    // capture its rows into the target
    const arriving = (await TransferReplica.of(target, SPACE, [])).within(fenced.scopes);
    await arriving.capture(
        {
            capture: () =>
                leaving.feed().capture(leaving.replica.captured, AbortSignal.timeout(4000), {
                    seal: async (_table, row) => row,
                }),
        },
        fenced,
        await Recipient.generate(world),
        async (_table, row) => row,
    );

    return arriving;
}

test("capture and delete subtree rows", async () => {
    // add a space, a room in it, a desk in the room and a scope outside, with a note in each
    const world = testSimulation().environment("test");
    const tables = [Scope.table, note, ...replicaTables];
    const source = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    const target = await TestDatabase.create(tables, {
        environment: world,
        isMigrated: true,
        isReplica: true,
    });
    onTestFinished(async () => {
        await source.close();
        await target.close();
    });
    await source.database.transaction(
        async (transaction) =>
            await transaction
                .insert(Scope.table)
                .values([
                    scopeRow(SPACE, "account"),
                    scopeRow("room", SPACE),
                    scopeRow("desk", "room"),
                    scopeRow("other", "account"),
                ]),
    );
    await source.database.transaction(
        async (transaction) =>
            await transaction.insert(note).values(
                [SPACE, "room", "desk", "other"].map((scope) => ({
                    id: `note-${scope}`,
                    scope,
                })),
            ),
    );

    // add a stale note in a child scope on the target, as an earlier capture left it
    await target.database.transaction(
        async (transaction) =>
            await transaction.insert(note).values({ id: "note-stale", scope: "desk" }),
    );

    // capture the source's rows over the subtree it fenced and verify them against its digest
    const arriving = await move(source.database, target.database, world);
    const notes = async () =>
        (await target.database.select({ id: note.id }).from(note)).map((row) => row.id).toSorted();
    const moved = await notes();

    // move only the subtree's rows, then delete them on the target
    await arriving.delete();
    expect({ moved, deleted: await notes() }).toEqual({
        moved: ["note-desk", "note-room", `note-${SPACE}`].toSorted(),
        deleted: [],
    });
});

test.each(["declared", "described"])(
    "capture rows into a %s table with more columns",
    async (kind) => {
        // open a source and a target with two added columns
        const world = testSimulation().environment("test");
        const declared = defineTable(
            "move_note",
            {
                /** The note's key. */
                id: text("id").primaryKey(),
                /** The scope the note lives in. */
                scope: text("scope").notNull(),
                /** The note's color. */
                color: text("color").notNull().default("gray"),
                /** The note's folder. */
                folder: text("folder"),
            },
            { log: {} },
        );
        const [state] = declareState([declared], "sqlite");
        const later =
            kind === "declared" ? declared : Table.describe(present(state, "the notes' state"));
        const source = await TestDatabase.create([Scope.table, note, ...replicaTables], {
            environment: world,
            isMigrated: true,
        });
        const target = await TestDatabase.create([later, Scope.table, ...replicaTables], {
            environment: world,
            isMigrated: true,
            isReplica: true,
        });
        onTestFinished(async () => {
            await source.close();
            await target.close();
        });
        await source.database.transaction(async (transaction) => {
            await transaction.insert(Scope.table).values(scopeRow(SPACE, "account"));
            await transaction.insert(note).values({ id: "note-1", scope: SPACE });
        });

        // capture and verify the source's rows
        await move(source.database, target.database, world);
        expect(await target.database.select().from(later)).toEqual([
            { id: "note-1", scope: SPACE, color: "gray", folder: null },
        ]);
    },
);
