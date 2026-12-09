import { t } from "@destack/locale";
import { Machine } from "@destack/machine";
import { home, machineInteraction } from "@destack/machine/scenario";
import { defineScenario } from "@destack/scenario";

/** The owner's home with the notebooks published. */
export const notebooksHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "notebooksHome",
    description: t`Publish the notebooks on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ publish: "notebooks" }],
});

/** The owner's home with the starter published. */
export const starterHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "starterHome",
    description: t`Publish the starter on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ publish: "starter" }],
});

/** The owner's home with the starter, viewer and greeter published. */
export const templatesHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "templatesHome",
    description: t`Publish the starter, viewer and greeter on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ publish: "starter" }, { publish: "viewer" }, { publish: "greeter" }],
});

/** The owner's home with the board installed as `work`. */
export const boardHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "boardHome",
    description: t`Install the board as work on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ install: "work", release: "board" }],
});

/** The owner's home with the board installed as `work` and the mention published. */
export const mentionHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "mentionHome",
    description: t`Install the board as work and publish the mention on the owner's home.`,
    from: home,
    parameters: {},
    when: [{ install: "work", release: "board" }, { publish: "mention" }],
});
