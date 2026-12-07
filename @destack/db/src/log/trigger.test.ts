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
            version: 6,
            digest: "42135c2f5bd412d70d483c2e8fee96b3d0aad9802c03955c7199b7be2b2c5484",
        },
        {
            dialect: "postgresql",
            version: 5,
            digest: "efa1d92ead0c67bcaa0d04d5ff189202a397e355162868adf48a276df5d75700",
        },
    ]);
});
