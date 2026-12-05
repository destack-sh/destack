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
