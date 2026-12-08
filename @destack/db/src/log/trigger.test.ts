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

        // expect each digest beside its number: changed tables raise the format, changed triggers their key
        expect(described).toEqual([
            {
                dialect: "sqlite",
                format: "destack.db.database/6",
                tables: "309a81688e2f77ecf8ddcabe8201ff24446893d614e38010091379e9fe46a689",
                triggerCacheKey: 6,
                triggers: "2f1cf9e71c6fe60317f661806b51df2bad86ad69388e93ca0da772a1e5752e46",
            },
            {
                dialect: "postgresql",
                format: "destack.db.database/6",
                tables: "e1f395581735840b921a6fe6f4928aac3ed7adf8ed05da9a2a4d86c3014a1efd",
                triggerCacheKey: 5,
                triggers: "97c383be013476866ef0728b194f551aebaaf5caaf25652cce66b177c370f2ab",
            },
        ]);
    },
);
