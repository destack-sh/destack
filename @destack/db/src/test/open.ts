import { onTestFinished } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import type * as declaration from "../declare/database.ts";
import type { Model } from "../query/model.ts";
import type { Table } from "../table/table.ts";
import { TestDatabase, type TestDatabaseOptions } from "./database.ts";

/** Open a migrated database with some tables, until the test finishes. */
export async function openTables<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
>(
    tables: declaration.Database<Models> | readonly Table[],
    options: Omit<TestDatabaseOptions, "environment"> = {},
) {
    // create the tables in a simulation of its own
    const simulation = testSimulation();
    const environment = simulation.environment("test");
    const storage = await TestDatabase.create<Models>(tables, {
        environment,
        isMigrated: true,
        ...options,
    });
    onTestFinished(() => storage.close());

    return { simulation, environment, storage, database: storage.database };
}
