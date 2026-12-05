import { Digest } from "@destack/schema";
import { expect, testOn } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { declareState } from "../migration/state.ts";
import { changeTables } from "./test/fixture.ts";
import { createLog, logTriggers, logVersion } from "./trigger.ts";

/** Run once, as the test generates both dialects. */
const onSqlite = testOn("sqlite");

onSqlite("raise the log version with every change of the log SQL", async () => {
    // digest the log and the change triggers of the fixture tables in each dialect
    const { crypto } = testSimulation().environment("test");
    const pinned = await Promise.all(
        (["sqlite", "postgresql"] as const).map(async (dialect) => {
            const statements = [
                ...createLog(dialect),
                ...declareState(changeTables, dialect).flatMap((state) =>
                    logTriggers.install(state, dialect),
                ),
            ];

            return {
                dialect,
                version: logVersion(dialect),
                digest: await Digest.json(statements, crypto),
            };
        }),
    );

    // pin each digest beside its version: existing databases take a changed log only once the version rises
    expect(pinned).toEqual([
        {
            dialect: "sqlite",
            version: 2,
            digest: "fb982c3fb9f04f349239123eda7f6fde533a0f75b696a0173a5243b4ecedfe48",
        },
        {
            dialect: "postgresql",
            version: 2,
            digest: "2950df1cf7e1cb925ab86976760100eb9f59187caa5e26fcb90fb99b5707368c",
        },
    ]);
});
