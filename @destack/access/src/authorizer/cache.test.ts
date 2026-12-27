import { testSimulation } from "@destack/test/world";
import { expect, onTestFinished, test } from "@destack/test";
import { defineDatabase, defineTable, text } from "@destack/db";
import { ReadSet } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { AuthorizerCache } from "./cache.ts";

/** One table, as a cache reads a database's commits alone. */
const definition = defineDatabase({
    name: "cache",
    tables: [defineTable("note", { id: text("id").primaryKey() })],
});

test("drop the least recently read roles past the limit", async () => {
    // open a cache over a database without a commit
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(definition, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const snapshot = storage.database.snapshot();
    const cache = new AuthorizerCache();
    const put = (scope: string) =>
        cache.putRoles(
            scope,
            { rows: [], permissions: [], relationships: [] },
            [],
            new ReadSet(),
            snapshot,
        );

    // fill it, read the first scope's roles, then cache one scope more
    const scopes = Array.from({ length: 64 }, (_, index) => `space-${index}`);
    for (const scope of scopes) {
        await put(scope);
    }
    await cache.getRoles("space-0", snapshot);
    await put("space-64");

    // drop the second scope's roles alone
    const kept = [];
    for (const scope of [...scopes, "space-64"]) {
        if ((await cache.getRoles(scope, snapshot)) !== undefined) {
            kept.push(scope);
        }
    }
    expect(kept).toEqual(["space-0", ...scopes.slice(2), "space-64"]);
});
