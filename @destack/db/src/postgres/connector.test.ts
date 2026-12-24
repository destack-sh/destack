import { Uuid } from "@destack/schema";
import { TestDatabase } from "../test/database.ts";
import postgres from "postgres";
import { ResourceId } from "@destack/resource";
import { expect, onTestFinished, refusal, testOn } from "@destack/test";
import { defineDatabase } from "../declare/database.ts";
import { text } from "../table/column.ts";
import { defineTable } from "../table/table.ts";
import { connectPostgres } from "./connection.ts";
import { PostgresConnector } from "./connector.ts";
import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { TEST_SCOPE } from "../test/database.ts";

/** Test against PostgreSQL alone, as the file tests its own connector or host. */
const onPostgresql = testOn("postgresql");

/** Notes with a title. */
const note = defineTable("note", { id: text("id").primaryKey(), title: text("title") });

/** The database with the notes. */
const notes = defineDatabase({ name: "notes", tables: [note] });

onPostgresql(
    "refuse an unmigrated PostgreSQL database, then open the migrated one as its sole writer",
    async () => {
        // run in a world of its own
        const world = testSimulation().environment("test");

        // store the notes in a schema of this run, dropped after the test
        const address = TestDatabase.address();
        const administration = postgres(address, { max: 1 });
        const name = `test_${Uuid.v4(testHost().random).replaceAll("-", "")}`;
        await administration.unsafe(`CREATE SCHEMA "${name}"`);
        onTestFinished(async () => {
            await administration.unsafe(`DROP SCHEMA "${name}" CASCADE`);
            await administration.end();
        });
        const connector = new PostgresConnector(new URL(address));
        const binding = {
            resource: ResourceId.parse("resource-01996ab0-0000-7000-8000-000000000001"),
            kind: "database",
            provider: "postgresql",
            reference: name,
        };

        // refuse the schema before its tables exist
        expect(await refusal(connector.connect(binding, notes, world))).toEqual([
            "PRECONDITION_FAILED",
            "MIGRATION_BLOCKED",
            "cannot open database 'notes': migrations not applied 'destack__db__note'",
        ]);

        // migrate the schema and write a note through a sole writer
        const migration = await connectPostgres(connector.cluster.href, notes, {
            environment: world,
            schema: name,
        });
        await migration.migrate(notes.tables, { scope: TEST_SCOPE });
        await migration.close();
        await using connection = await connector.connect(binding, notes, world);
        await connection.insert(note).values({ id: "first", title: "Hello" });
        expect({
            openChannel: connection.state.openChannel,
            notes: await connection.select().from(note),
        }).toEqual({ openChannel: undefined, notes: [{ id: "first", title: "Hello" }] });
    },
);
