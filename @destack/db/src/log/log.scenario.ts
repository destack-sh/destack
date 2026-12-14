import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { databaseInteraction } from "../scenario/interaction.ts";
import { Log } from "./log.ts";

/** Read the watched log head, a log page, and a point-in-time snapshot over a populated table. */
export const readLogAndSnapshot = defineScenario({
    of: Log,
    interaction: databaseInteraction,
    name: "readLogAndSnapshot",
    description: t`Read the watched log head, a log page and a point-in-time snapshot over a populated table.`,
    parameters: { seed: 200, calls: 50, warmup: 10 },
    when: [
        { insert: { rows: "{seed}" } },
        {
            read: { source: "log" },
            operation: "log.position",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
        {
            read: { source: "log", limit: 50 },
            operation: "log.read",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 2 }],
        },
        {
            read: { source: "snapshot", limit: 50 },
            operation: "snapshot.list",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 1 }],
        },
    ],
    then: [{ count: "notes", is: "{seed}" }],
});
