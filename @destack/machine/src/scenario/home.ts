import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Machine } from "../machine/machine.ts";
import { machineInteraction } from "./interaction.ts";

/** The owner's home served on its cloud computer, which machine scenarios start from. */
export const home = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "home",
    description: t`Serve the owner's home on its cloud computer.`,

    parameters: {},
    when: [],
});

/** The owner's home followed by three personal computers, which many scenarios start from. */
export const computers = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "computers",
    description: t`Open three personal computers on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ open: "laptop" }, { open: "desktop" }, { open: "tablet" }],
});
