import { Digest, toJsonSchema } from "@destack/schema";
import { expect, testOn } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { declareState, TableRecord } from "../migration/state.ts";
import { changeTables } from "./test/fixture.ts";
import { DATABASE_FORMAT } from "./format.ts";
import { createLog, logTriggers, logTriggerKey } from "./trigger.ts";

/** Run once, as the test generates both dialects. */
const onSqlite = testOn("sqlite");

onSqlite("digest the log, the stored state and the triggers beside their numbers", async () => {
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
                state: await Digest.json(toJsonSchema(TableRecord), crypto),
                triggerCacheKey: logTriggerKey(dialect),
                triggers: await Digest.json(triggers, crypto),
            };
        }),
    );

    // expect each digest beside its number: a change of the log's tables or of the state raises the format, a trigger or trigger function change raises the trigger key
    expect(described).toEqual([
        {
            dialect: "sqlite",
            format: "destack.db.database/4",
            tables: "7651d49b147b7699392645ecd8843d7e422b445b05fa9622ed8c24c0c6d0ae89",
            state: "5cca50c0c4cf077853944483fb0aefc02251830caf726f565fef22799bba6ec9",
            triggerCacheKey: 8,
            triggers: "b626af53586159d59c78ef99198f0e315d72f43c2eb3468a30ae174e7aa1f445",
        },
        {
            dialect: "postgresql",
            format: "destack.db.database/4",
            tables: "ac70c8fef8a93a1e9695cb7dd5d97a6646b4bdb0db2c8efefcbd3367a7597d6d",
            state: "5cca50c0c4cf077853944483fb0aefc02251830caf726f565fef22799bba6ec9",
            triggerCacheKey: 8,
            triggers: "97c383be013476866ef0728b194f551aebaaf5caaf25652cce66b177c370f2ab",
        },
    ]);
});
