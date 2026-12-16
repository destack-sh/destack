import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { databaseInteraction } from "../scenario/interaction.ts";
import { DatabaseConnection } from "./connection.ts";

/** Insert, read and update notes among a thousand, and insert them in log transactions. */
export const query = defineScenario({
    of: DatabaseConnection,
    interaction: databaseInteraction,
    name: "query",
    description: t`Insert, read and update notes among a thousand, and insert them in log transactions.`,
    parameters: { notes: 1000, times: 100, warmup: 10 },
    when: [
        { insert: { rows: "{notes}" } },
        {
            insert: { rows: 1 },
            operation: "row.insert",
            times: "{times}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration" }, atMost: 2 },
                { metric: { name: "destack.transaction.run.duration" }, atMost: 1 },
            ],
        },
        {
            read: {},
            operation: "row.get",
            times: "{times}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 1 }],
        },
        {
            read: { limit: 50 },
            operation: "row.list",
            times: "{times}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 1 }],
        },
        {
            update: {},
            operation: "row.update",
            times: "{times}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration" }, atMost: 2 },
                { metric: { name: "destack.transaction.run.duration" }, atMost: 1 },
            ],
        },
        {
            transact: {},
            operation: "row.transact",
            times: "{times}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration" }, atMost: 6 },
                { metric: { name: "destack.transaction.run.duration" }, atMost: 2 },
            ],
        },
    ],
    then: [{ count: "notes", is: "{notes + warmup + times + warmup + times}" }],
});
