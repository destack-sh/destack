import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { objectInteraction } from "../scenario/interaction.ts";
import { notesExample } from "../test/note.ts";
import { ObjectType } from "./object.ts";

/** Run each verb of a type as one person, each within its statements on every database. */
export const runEachVerb = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "runEachVerb",
    description: t`Create, get, list, update, nest and delete notebooks as one person, each verb within its statements.`,
    given: { examples: [notesExample] },
    parameters: { calls: 10, warmup: 10 },
    when: [
        {
            operation: "notebook.create",
            times: "{calls}",
            warmup: "{warmup}",
            step: {
                call: "notebook.create",
                as: "alice",
                input: { name: "book {n}" },
                bind: "books",
            },
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 9 }],
        },
        {
            operation: "notebook.get",
            times: "{calls}",
            warmup: "{warmup}",
            step: { call: "notebook.get", as: "alice", input: { id: "$books.{n}" } },
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 2 }],
        },
        {
            operation: "notebook.list",
            times: "{calls}",
            warmup: "{warmup}",
            step: { call: "notebook.list", as: "alice", input: { limit: 20 } },
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
        {
            operation: "notebook.update",
            times: "{calls}",
            warmup: "{warmup}",
            step: {
                call: "notebook.update",
                as: "alice",
                input: { id: "$books.{n}", name: "renamed {n}" },
            },
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 9 }],
        },
        {
            operation: "note.create",
            times: "{calls}",
            warmup: "{warmup}",
            step: {
                call: "note.create",
                as: "alice",
                input: { parent: { id: "$books.{n}" }, title: "note {n}" },
            },
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 11 }],
        },
        {
            operation: "notebook.delete",
            times: "{calls}",
            warmup: "{warmup}",
            step: { call: "notebook.delete", as: "alice", input: { id: "$books.{n}" } },
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 12 }],
        },
    ],
    then: [{ observe: { count: "notebook" }, is: 0 }],
});
