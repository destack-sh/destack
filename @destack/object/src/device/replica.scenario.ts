import { defineScenario } from "@destack/scenario";
import { clientInteraction } from "../scenario/interaction.ts";
import { notesExample } from "../test/note.ts";
import { trackerExample } from "../test/tracker.ts";
import { DeviceReplica } from "./replica.ts";

/** Predict, confirm and read a person's notebooks through their client's replica. */
export const predict = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "predict",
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
export const predictInWasm = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "predictInWasm",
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

/** Predict and confirm rich text edits on a followed page through a WASM SQLite client replica. */
export const editTextInWasm = defineScenario({
    of: DeviceReplica,
    interaction: clientInteraction,
    name: "editTextInWasm",
    from: trackerExample,
    globals: { storage: "wasm" },
    parameters: { calls: 10, warmup: 5 },
    when: [
        {
            call: "page.create",
            as: "alice",
            input: { title: "Draft" },
            until: "confirmed",
            bind: "pages",
            times: 1,
        },
        {
            query: "page",
            as: "alice",
            times: 1,
        },
        {
            call: "page.edit",
            as: "alice",
            input: {
                id: "$pages.0",
                field: "body",
                edits: [{ insert: "word ", run: "p.{n}", start: 0 }],
            },
            until: "predicted",
            operation: "text.predict",
            times: "{calls}",
            warmup: "{warmup}",
        },
        {
            call: "page.edit",
            as: "alice",
            input: {
                id: "$pages.0",
                field: "body",
                edits: [{ insert: "word ", run: "c.{n}", start: 0 }],
            },
            until: "confirmed",
            operation: "text.confirm",
            times: "{calls}",
            warmup: "{warmup}",
        },
    ],
});
