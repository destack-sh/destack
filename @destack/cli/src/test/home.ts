import { Machine } from "@destack/machine";
import { home, machineInteraction } from "@destack/machine/scenario";
import { defineScenario } from "@destack/scenario";

/** The owner's home with the notebooks published. */
export const notebooksHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "notebooksHome",
    from: home,
    parameters: {},
    when: [{ publish: "notebooks" }],
});

/** The owner's home with the notes published. */
export const notesHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "notesHome",
    from: home,
    parameters: {},
    when: [{ publish: "notes" }],
});

/** The owner's home with the starter published. */
export const starterHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "starterHome",
    from: home,
    parameters: {},
    when: [{ publish: "starter" }],
});

/** The owner's home with the starter, viewer and greeter published. */
export const templatesHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "templatesHome",
    from: starterHome,
    parameters: {},
    when: [{ publish: "viewer" }, { publish: "greeter" }],
});

/** The owner's home with the board installed as `work`. */
export const boardHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "boardHome",
    from: home,
    parameters: {},
    when: [{ install: "board", name: "work" }],
});

/** The owner's home with the board installed as `work` and the mention published. */
export const mentionHome = defineScenario({
    of: Machine,
    interaction: machineInteraction,
    name: "mentionHome",
    from: boardHome,
    parameters: {},
    when: [{ publish: "mention" }],
});
