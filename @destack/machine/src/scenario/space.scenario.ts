import { t } from "@destack/locale";
import { space } from "@destack/account/object";
import { defineScenario } from "@destack/scenario";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** Create a space until the home computer serves it. */
export const create = defineScenario({
    of: space,
    interaction: machineInteraction,
    name: "create",
    description: t`Create a space until the home computer serves it.`,

    from: home,
    parameters: {},
    when: [
        {
            create: "team",
            operation: "space.create",
            times: 1,
            then: [{ spans: { name: "destack.space.start", host: "home" }, count: 1 }],
        },
    ],
});

/** Move a space to the owner's laptop until it serves it. */
export const move = defineScenario({
    of: space,
    interaction: machineInteraction,
    name: "move",
    description: t`Move a space to the owner's laptop until it serves it.`,

    from: home,
    parameters: {},
    when: [
        { create: "team" },
        { open: "laptop" },
        {
            move: "team",
            computer: "laptop",
            operation: "space.move",
            times: 1,
            then: [{ spans: { name: "destack.space.start", host: "laptop" }, count: 1 }],
        },
    ],
});
