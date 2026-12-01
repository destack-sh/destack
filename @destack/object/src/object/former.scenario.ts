import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { objectInteraction } from "../scenario/interaction.ts";
import { trackerExample } from "../test/tracker.ts";
import { ObjectType } from "./object.ts";

/** Rename teams' keys and address them by the old ones, each within its statements. */
export const renameKeys = defineScenario({
    of: ObjectType,
    interaction: objectInteraction,
    name: "renameKeys",
    description: t`Rename teams' keys and get the teams by their former keys, each verb within its statements.`,
    from: trackerExample,
    parameters: { calls: 10, warmup: 10 },
    when: [
        {
            call: "team.create",
            as: "alice",
            input: { key: "old{n}" },
            bind: "teams",
            operation: "team.create",
            times: 20,
        },
        {
            call: "team.update",
            as: "alice",
            input: { id: "$teams.{n}", key: "new{n}" },
            operation: "team.update",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 14 }],
        },
        {
            call: "team.get",
            as: "alice",
            input: { id: "old{n}" },
            operation: "team.get",
            times: "{calls}",
            warmup: "{warmup}",
            then: [{ metric: { name: "db.client.operation.duration" }, atMost: 3 }],
        },
    ],
    then: [{ count: "team", is: 20 }],
});
