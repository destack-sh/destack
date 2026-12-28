import { pathToFileURL } from "node:url";
import { SqliteDatabaseHost } from "@destack/db/sqlite/host";
import type { DatabaseCluster } from "@destack/db/database";
import { PostgresDatabaseHost } from "@destack/db/postgres";
import { TestDatabase } from "@destack/db/test";
import type { Environment } from "@destack/environment";
import { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SpaceDatabase } from "./database.ts";

/** The spaces' databases as SQLite files below a directory, or as schemas of the test cluster. */
const BACKENDS = {
    sqlite: {
        cluster: (directory: string, environment: Environment<"files" | "server">) =>
            new SqliteDatabaseHost(pathToFileURL(`${directory}/`), environment),
    },
    postgresql: {
        cluster: (_directory: string, environment: Environment<"files" | "server">) =>
            new PostgresDatabaseHost(new URL(TestDatabase.address()), environment),
    },
};

test("keep a space's own database, listing it and reopening it at its log until deleted", async () => {
    // open the database cluster on the run's database backend
    const provider = TestDatabase.target();
    const backend = BACKENDS[provider];
    const environment = testHost();
    const directory = await environment.files.makeTemporaryDirectory("storage-");
    const spaceSchema = SpaceDatabase.declare();

    await using cluster: DatabaseCluster = backend.cluster(directory, environment);

    // create and migrate a space's own database, then reopen it
    const space = Identifier.create("space", environment);
    const reference = cluster.reference(space, space);
    await cluster.create(reference);
    const first = await cluster.connect(reference, spaceSchema.main);
    await first.migrate(spaceSchema.main.tables, { scope: space });
    await first.declareApplied(spaceSchema.replicated);
    const position = await first.log.position();
    await first.close();

    const reopened = await cluster.connect(reference, spaceSchema.main);
    const reopenedAt = await reopened.log.position();
    await reopened.close();

    // list the space, then drop its database
    const listed = await cluster.scopes("space-");
    const isStored = (await cluster.bytes(reference)) > 0;
    await cluster.drop(reference);
    const remaining = await cluster.bytes(reference).then(
        () => "kept",
        () => "dropped",
    );
    expect({
        provider: cluster.provider,
        listed: listed.includes(space),
        isSameLog: reopenedAt.log === position.log,
        isStored,
        deleted: (await cluster.scopes("space-")).includes(space),
        remaining,
    }).toEqual({
        provider,
        listed: true,
        isSameLog: true,
        isStored: true,
        deleted: false,
        remaining: "dropped",
    });

    await environment.files.remove(directory, { recursive: true });
});
