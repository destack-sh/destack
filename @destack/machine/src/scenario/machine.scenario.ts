import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Machine } from "../machine/machine.ts";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Wake a home holding a team's issues after a night. */
export const resume = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "resume",
    description: t`Wake a home holding a team's issues after a night.`,

    from: home,
    parameters: { members: 3, issues: 50, night: 28_800_000 },
    when: [
        { publish: "apps" },
        { install: "apps" },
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
        { jump: "{night}", operation: "machine.wake", times: 1 },
    ],
    then: [{ count: "issue", is: "{issues}" }],
});

/** Restart a home computer followed by three computers. */
export const restart = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "restart",
    description: t`Restart a home computer followed by three computers.`,

    from: home,
    parameters: { restarts: 2 },
    when: [
        { open: "laptop" },
        { open: "desktop" },
        { open: "tablet" },
        {
            restart: {},
            operation: "machine.restart",
            times: "{restarts}",
            then: [
                { spans: { name: "destack.space.start", host: "home" }, count: "{restarts * 4}" },
            ],
        },
    ],
});
