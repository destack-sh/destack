import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Machine } from "../machine/machine.ts";
import { machineInteraction } from "./interaction.ts";
import { issued } from "./feed.scenario.ts";
import { home } from "./home.ts";

/** Wake a home holding a team's issues after a night. */
export const resume = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "resume",
    description: t`Wake a home holding a team's issues after a night.`,

    from: issued,
    parameters: { writes: 10, night: 28_800_000 },
    when: [{ jump: "{night}", operation: "machine.wake", times: 1 }],
    then: [{ count: "issue", is: "{writes}" }],
});

/** Restart a home computer followed by a computer. */
export const restart = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "restart",
    description: t`Restart a home computer followed by a computer.`,

    from: home,
    parameters: { restarts: 2 },
    when: [
        { open: "laptop" },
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
