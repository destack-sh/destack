import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { objectInteraction } from "../scenario/interaction.ts";
import { notesExample } from "../test/note.ts";
import { trackerExample } from "../test/tracker.ts";
import { ObjectType } from "./object.ts";

/** Run each verb of a type as one person, each within its statements on every database. */
export const runEachVerb = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "runEachVerb",
    description: t`Create, get, list, update, nest and delete notebooks as one person, each verb within its statements.`,
    from: notesExample,
    parameters: { calls: 10, warmup: 10 },
    when: [
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "book {n}" },
            bind: "books",
            operation: "notebook.create",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 9 }],
        },
        {
            call: "notebook.get",
            as: "alice",
            input: { id: "$books.{n}" },
            operation: "notebook.get",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 2 }],
        },
        {
            call: "notebook.list",
            as: "alice",
            input: { limit: 20 },
            operation: "notebook.list",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
        {
            call: "notebook.update",
            as: "alice",
            input: { id: "$books.{n}", name: "renamed {n}" },
            operation: "notebook.update",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 9 }],
        },
        {
            call: "note.create",
            as: "alice",
            input: { parent: { id: "$books.{n}" }, title: "note {n}" },
            operation: "note.create",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 11 }],
        },
        {
            call: "notebook.delete",
            as: "alice",
            input: { id: "$books.{n}" },
            operation: "notebook.delete",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 12 }],
        },
    ],
    then: [{ total: "notebook", is: 0 }],
});

/** List a page of notebooks from a larger collection, reusing the shared dataflow. */
export const listManyNotebooks = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "listManyNotebooks",
    description: t`Create a hundred notebooks and list a page of them repeatedly.`,
    from: notesExample,
    parameters: { notebooks: 100, calls: 10, warmup: 5 },
    when: [
        {
            call: "notebook.create",
            as: "alice",
            input: { name: "book {n}" },
            times: "{notebooks}",
        },
        {
            call: "notebook.list",
            as: "alice",
            input: { limit: 50 },
            operation: "notebook.list",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
    ],
    then: [{ total: "notebook", is: 100 }],
});

/** Collaborate across two people on a team's issues: create, filter, update and read. */
export const collaborateOnIssues = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "collaborateOnIssues",
    description: t`Create issues as one person, then list, update and read them across two people.`,
    from: trackerExample,
    parameters: { issues: 40, calls: 10, warmup: 5 },
    when: [
        {
            call: "team.create",
            as: "alice",
            input: { key: "ENG" },
            bind: "teams",
            times: 1,
        },
        {
            call: "issue.create",
            as: "alice",
            input: { team: { id: "$teams.0" }, title: "issue {n}" },
            bind: "issues",
            times: "{issues}",
        },
        {
            call: "issue.list",
            as: "bob",
            input: { where: { team: { id: "$teams.0" } }, limit: 25 },
            operation: "issue.list",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
        {
            call: "issue.update",
            as: "alice",
            input: { id: "$issues.{n}", title: "updated {n}" },
            operation: "issue.update",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 11 }],
        },
        {
            call: "issue.get",
            as: "alice",
            input: { id: "$issues.{n}" },
            operation: "issue.get",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 3 }],
        },
    ],
    then: [{ total: "issue", is: "{issues}" }],
});
