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
            version: 5,
            digest: "ebb0d52938e6d370662f27b1b19551bcc77f7f0108b0b8ed661824c87a3e0b57",
        },
        {
            dialect: "postgresql",
            version: 4,
            digest: "5e42bee1e6cdae0e636e1768cce52b45e5d48a0757662c0ef745576e6534e05b",
        },
    ]);
});
