import { Digest } from "@destack/schema";
import { expect, testOn } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { declareState } from "../migration/state.ts";
import { changeTables } from "./test/fixture.ts";
import { DATABASE_FORMAT } from "./schema.ts";
import { createLog, logTriggers, logTriggerKey } from "./trigger.ts";

/** Run once, as the test generates both dialects. */
const onSqlite = testOn("sqlite");

onSqlite(
    "digest the log's tables beside the format and its triggers beside their key",
    async () => {
        // digest the log's tables and the change triggers of the fixture tables in each dialect
        const { crypto } = testSimulation().environment("test");
        const described = await Promise.all(
            (["sqlite", "postgresql"] as const).map(async (dialect) => {
                const triggers = declareState(changeTables, dialect).flatMap((state) =>
                    logTriggers.install(state, dialect),
                );

                return {
                    dialect,
                    format: DATABASE_FORMAT.tag,
                    tables: await Digest.json(createLog(dialect), crypto),
                    triggerCacheKey: logTriggerKey(dialect),
                    triggers: await Digest.json(triggers, crypto),
                };
            }),
        );

        // expect each digest beside its number: a table layout change raises the format, a trigger or trigger function change raises the trigger key
        expect(described).toEqual([
            {
                dialect: "sqlite",
                format: "destack.db.database/6",
                tables: "309a81688e2f77ecf8ddcabe8201ff24446893d614e38010091379e9fe46a689",
                triggerCacheKey: 7,
                triggers: "b626af53586159d59c78ef99198f0e315d72f43c2eb3468a30ae174e7aa1f445",
            },
            {
                dialect: "postgresql",
                format: "destack.db.database/6",
                tables: "da0e8a5590a0ad659798090d8973fcda7efc965f8d3f3f9cd4e0c7288376cfad",
                triggerCacheKey: 6,
                triggers: "97c383be013476866ef0728b194f551aebaaf5caaf25652cce66b177c370f2ab",
            },
        ]);
    },
);
