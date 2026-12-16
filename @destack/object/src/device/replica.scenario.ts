import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { clientInteraction } from "../scenario/interaction.ts";
import { notesExample } from "../test/note.ts";
import { DeviceReplica } from "./replica.ts";

/** Predict, confirm and read a person's notebooks through their client's replica. */
export const predict = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "predict",
    description: t`Create notebooks through a person's client, waiting for the prediction or the confirmation, and read them back.`,
    from: notesExample,
    parameters: { calls: 10, warmup: 10 },
    when: [
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "predicted {n}" },
            until: "predicted",
            bind: "predicted",
            operation: "replica.predict",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 16 }],
        },
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "confirmed {n}" },
            until: "confirmed",
            bind: "confirmed",
            operation: "replica.confirm",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 45 }],
        },
        {
            query: "notebook",
            as: "alice",
            operation: "replica.read",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
    ],
});

/** Follow a person's notebooks through their client's replica until its first result. */
export const follow = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "follow",
    description: t`Follow a person's hundred notebooks through their client until the first result.`,
    from: notesExample,
    parameters: { notebooks: 100 },
    when: [
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "book {n}" },
            until: "confirmed",
            times: "{notebooks}",
        },
        { query: "notebook", as: "alice", operation: "replica.follow", times: 1 },
    ],
});

/** Predict, confirm and follow notebooks through a disk-backed WASM SQLite client replica. */
export const wasm = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "wasm",
    description: t`Create notebooks through a person's client, waiting for the prediction or the confirmation, and read them back.`,
    from: notesExample,
    globals: { storage: "wasm" },
    parameters: { calls: 10, warmup: 5 },
    when: [
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "predicted {n}" },
            until: "predicted",
            bind: "predicted",
            operation: "replica.predict",
            times: "{calls}",
            warmup: "{warmup}",
        },
        {
            query: "notebook",
            as: "alice",
            operation: "replica.follow",
            times: 1,
        },
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "confirmed {n}" },
            until: "confirmed",
            bind: "confirmed",
            operation: "replica.confirm",
            times: "{calls}",
            warmup: "{warmup}",
        },
    ],
});
