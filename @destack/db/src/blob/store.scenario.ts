import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { databaseInteraction } from "../scenario/interaction.ts";
import { BlobStore } from "./store.ts";

/** Store blobs the size of build modules and fetch them back. */
export const storeAndFetchModules = defineScenario({
    of: BlobStore,
    interaction: databaseInteraction,
    name: "storeAndFetchModules",
    description: t`Store blobs the size of build modules and fetch them back.`,
    parameters: { bytes: 65_536, times: 100, warmup: 1 },
    when: [
        {
            store: { bytes: "{bytes}" },
            operation: "blob.write",
            times: "{times}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration" }, atMost: 4 },
                { metric: { name: "destack.transaction.run.duration" }, atMost: 2 },
            ],
        },
        {
            fetch: {},
            operation: "blob.fetch",
            times: "{times}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 1 }],
        },
    ],
    then: [{ count: "blobs", is: "{warmup + times}" }],
});
