import { defineScenario } from "@destack/scenario";
import { Machine } from "../machine/machine.ts";
import { machineInteraction } from "./interaction.ts";

/** The universe with its owner signed up, which every machine world starts from. */
export const universe = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "universe",

    parameters: {},
    when: [],
});

/** The owner's home served on its cloud computer, which machine scenarios start from. */
export const home = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "home",

    from: universe,
    parameters: {},
    when: [{ open: "home" }, { seed: {} }],
});

/** The owner's home followed by three personal computers, which many scenarios start from. */
export const computers = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "computers",
    from: home,
    parameters: {},
    when: [{ open: "laptop" }, { open: "desktop" }, { open: "tablet" }],
});

/** The owner's home with the journal published. */
export const journalHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "journalHome",
    from: home,
    parameters: {},
    when: [{ publish: "journal" }],
});
