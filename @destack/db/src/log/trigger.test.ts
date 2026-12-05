import { Digest } from "@destack/schema";
import { expect, testOn } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { declareState } from "../migration/state.ts";
import { changeTables } from "./test/fixture.ts";
import { logTriggers, logVersion } from "./trigger.ts";

/** Run once, as the test generates both dialects. */
const onSqlite = testOn("sqlite");

onSqlite("raise the trigger version with every change of the trigger SQL", async () => {
    // digest the change triggers of the fixture tables in each dialect
    const { crypto } = testSimulation().environment("test");
    const pinned = await Promise.all(
        (["sqlite", "postgresql"] as const).map(async (dialect) => {
            const statements = declareState(changeTables, dialect).flatMap((state) =>
                logTriggers.install(state, dialect),
            );

            return {
                dialect,
                version: logVersion(dialect),
                digest: await Digest.json(statements, crypto),
            };
        }),
    );

    // pin each digest beside its version: existing files take changed triggers only once the version rises
    expect(pinned).toEqual([
        {
            dialect: "sqlite",
            version: 2,
            digest: "577ce673631c3b58d06212ed9b9ab111258f41989613072518b7c52fc85cee14",
        },
        {
            dialect: "postgresql",
            version: 1,
            digest: "97c383be013476866ef0728b194f551aebaaf5caaf25652cce66b177c370f2ab",
        },
    ]);
});
