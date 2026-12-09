import { t } from "@destack/locale";
import { device } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Sync a team's fifty issues onto a member's new device. */
export const sync = defineScenario({
    of: device,
    interaction: machineInteraction,
    name: "sync",
    description: t`Sync a team's fifty issues onto a member's new device.`,

    from: home,
    parameters: { members: 3, issues: 50 },
    when: [
        { publish: "apps" },
        { install: "apps", release: "apps" },
        { join: { members: "{members}", devices: 1 } },
        { call: "team.create", as: "owner", input: { name: "Platform" }, bind: "team" },
        {
            call: "team.grant",
            as: "owner",
            input: { id: "$team", relation: "member", subject: "@member{n}" },
            times: "{members}",
        },
        {
            call: "issue.create",
            as: "member0",
            input: { parent: { id: "$team" }, title: "Issue {n}" },
            repeat: "{issues}",
        },
        {
            connect: "member0",
            devices: 1,
            operation: "device.sync",
            times: 1,
            then: [
                { spans: { name: "destack.replica.apply", host: "member0.device1" }, atMost: 3 },
            ],
        },
    ],
    then: [{ count: "issue", on: "member0.device1", is: "{issues}" }],
});
