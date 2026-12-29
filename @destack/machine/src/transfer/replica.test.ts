import { expect, test, onTestFinished } from "@destack/test";
import { declareState, defineTable, sql, TABLE, Table, text } from "@destack/db";
import {
    type DatabaseConnection,
    DatabaseHandle,
    SnapshotManifest,
    SnapshotPage,
} from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { testSimulation } from "@destack/object/test";
import { Recipient } from "@destack/identity";
import { present, schema } from "@destack/schema";
import type { Environment } from "@destack/environment";
import { MemoryContentStore } from "@destack/resource";
import { Scope, replicaTables } from "@destack/sync";
import { Feed } from "@destack/sync/dataflow";
import { SpaceDatabase } from "../space/database.ts";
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

test("capture and snapshot encrypted columns as stored", async () => {
    // store a row with a secret in each encrypted column of a space's tables, unchecked
    const world = testSimulation().environment("test");
    const tables = [...SpaceDatabase.declare().main.tables, note];
    const options = { environment: world, isMigrated: true, dialect: "sqlite" } as const;
    const opened = await TestDatabase.create(tables, options);
    onTestFinished(() => opened.close());
    const { database } = opened;
    const cipher = present(database.state.cipher, "the database's cipher");
    const encrypted = database.tables.filter((table) =>
        table[TABLE].entries.some(([, column]) => column.definition.encryption !== undefined),
    );
    const secrets: string[] = [];
    await database.executeScript(
        "PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON",
        new Set(),
    );
    for (const table of encrypted) {
        const columns = table[TABLE].entries
            .map(([, { definition }]) => definition)
            .filter((definition) => definition.generated === undefined);
        const values = columns.map((definition) => {
            const { name, encryption, kind } = definition;
            if (encryption !== undefined) {
                const secret = `secret of ${table[TABLE].sqlName} ${name}`;
                secrets.push(secret);

                return cipher.encrypt(
                    kind === "json" ? JSON.stringify(secret) : secret,
                    name,
                    encryption,
                );
            } else if (name === "scope") {
                return SPACE;
            } else if (definition.nullable) {
                return null;
            } else {
                return kind === "json" ? "{}" : kind === "text" ? "text" : 1;
            }
        });
        const names = columns.map(({ name }) => sql.identifier(name));
        const written = values.map((value) => sql`${value}`);
        await database.transaction(
            async (transaction) =>
                await transaction.run(
                    sql`INSERT INTO ${table} (${sql.join(names, sql`, `)}) VALUES (${sql.join(written, sql`, `)})`,
                ),
        );
    }

    // read the rows' text in a capture's pages and in a snapshot's
    const queries = Object.fromEntries(
        encrypted.map((table) => [table[TABLE].sqlName, { table, scopes: [SPACE] }]),
    );
    const feed = new Feed(database, encrypted);
    const captured = await Array.fromAsync(feed.capture(queries, AbortSignal.timeout(4000)));
    const store = new MemoryContentStore(world.crypto);
    const handle = { database, tables: encrypted };
    const manifest = await SnapshotManifest.read(
        store,
        await DatabaseHandle.snapshot(handle, store),
    );
    const pages: unknown[] = [];
    for (const { state, pages: listed } of Object.values(manifest.tables)) {
        for (const page of listed) {
            pages.push(await SnapshotPage.read(store, page, Table.describe(state), world));
        }
    }

    // find each row in both, and no secret
    const texts = [JSON.stringify(captured), JSON.stringify(pages)];
    expect({
        captured: captured.flatMap(({ changes }) => changes.map(({ table }) => table)).toSorted(),
        pages: pages.length,
        readable: secrets.filter((secret) => texts.some((pageText) => pageText.includes(secret))),
    }).toEqual({
        captured: encrypted.map((table) => table[TABLE].sqlName).toSorted(),
        pages: encrypted.length,
        readable: [],
    });
});
