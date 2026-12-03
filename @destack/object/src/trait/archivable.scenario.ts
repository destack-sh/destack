import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { objectInteraction } from "../scenario/interaction.ts";
import { trackerExample } from "../test/tracker.ts";
import { ObjectType } from "../object/object.ts";

/** Archive issues, list the archive, and unarchive them, each within its statements. */
export const archiveIssues = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "archiveIssues",
    description: t`Archive issues, list them from the archive and unarchive them, each verb within its statements.`,
    from: trackerExample,
    parameters: { calls: 10, warmup: 10 },
    when: [
        {
            call: "team.create",
            as: "alice",
            input: { key: "TRK" },
            bind: "teams",
            operation: "team.create",
            times: 1,
        },
        {
            call: "issue.create",
            as: "alice",
            input: { team: { id: "$teams.0" }, title: "issue {n}" },
            bind: "issues",
            operation: "issue.create",
            times: "{calls + warmup}",
        },
        {
            call: "issue.archive",
            as: "alice",
            input: { id: "$issues.{n}" },
            operation: "issue.archive",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 10 }],
        },
        {
            call: "issue.list",
            as: "alice",
            input: { archived: "only", limit: 20 },
            operation: "issue.list",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, count: 0 }],
        },
        {
            call: "issue.unarchive",
            as: "alice",
            input: { id: "$issues.{n}" },
            operation: "issue.unarchive",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 9 }],
        },
    ],
    then: [{ total: "issue", is: "{calls + warmup}" }],
});
