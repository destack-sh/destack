import { pathToFileURL } from "node:url";
import { DatabaseKind } from "@destack/db";
import { databaseProvider } from "@destack/db/database";
import * as sqlite from "@destack/db/sqlite/host";
import * as object from "@destack/installation/object";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ids } from "../test/index.ts";
import { ProviderIndex } from "./resource.ts";

test("resolve database references", async () => {
    // index a local SQLite provider below a root, and a provider whose references are remote addresses
    const root = pathToFileURL("/machine/databases/");
    const local = databaseProvider(
        new sqlite.SqliteDatabaseHost(root, testHost()),
        object.database,
    );
    const remote = { kind: DatabaseKind, code: "postgres", object: object.database };
    const index = new ProviderIndex(ids.machine, [local, remote]);

    // resolve each reference to where a workload on this machine opens it
    const reached = (provider: string, reference: string) =>
        index.resolve({ kind: DatabaseKind.name, provider, reference });
    expect([
        reached("sqlite", `${ids.space}/database-01996ab0-0000-7000-8000-000000000006.db`),
        reached("postgres", "postgres://database.test/notes"),
    ]).toEqual([
        `file:///machine/databases/${ids.space}/database-01996ab0-0000-7000-8000-000000000006.db`,
        "postgres://database.test/notes",
    ]);
});
