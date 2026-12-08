import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { notebooks } from "./view.ts";

/** List a space's notebooks by name. */
export const notebooksListed = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "listed",
    description: t`List a space's notebooks by name.`,
    parameters: {},
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Recipes" } },
        { call: "notebook.create", as: "owner", input: { name: "Garden" } },
    ],
    then: [{ text: { role: "list" }, is: "GardenRecipes" }],
});

/** Add notebooks one by one to a list. */
export const notebooksAdded = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "added",
    description: t`Add notebooks one by one to a list.`,
    parameters: { added: 20, warmup: 5 },
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Listed" } },
        {
            click: { role: "button", name: "Add" },
            operation: "notebook.add",
            times: "{added}",
            warmup: "{warmup}",
        },
    ],
    then: [{ count: { role: "heading", name: "Notebooks" }, is: 1 }],
});

/** List the notebooks again, over the replica that has them. */
export const notebooksListedAgain = defineScenario({
    of: notebooks,
    interaction: viewInteraction,
    name: "listedAgain",
    description: t`List the notebooks again, over the replica that has them.`,
    parameters: { lists: 20, warmup: 5 },
    when: [
        { call: "notebook.create", as: "owner", input: { name: "Listed" } },
        {
            click: { role: "button", name: "List again" },
            operation: "notebook.list",
            times: "{lists}",
            warmup: "{warmup}",
        },
    ],
    then: [{ count: { role: "heading", name: "Notebooks" }, is: 1 }],
});
